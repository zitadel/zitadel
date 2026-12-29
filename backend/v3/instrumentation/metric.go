package instrumentation

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"sync"

	google_metric "github.com/GoogleCloudPlatform/opentelemetry-operations-go/exporter/metric"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"go.opentelemetry.io/contrib/exporters/autoexport"
	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetricgrpc"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/prometheus"
	"go.opentelemetry.io/otel/exporters/stdout/stdoutmetric"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/sdk/instrumentation"
	sdk_metric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/resource"

	"github.com/zitadel/zitadel/internal/zerrors"
)

type MetricConfig struct {
	Exporter ExporterConfig
	// DropInstruments lists the names of metric instruments which are not
	// recorded nor exported. Names may contain the wildcards "*" and "?".
	DropInstruments []string
}

type Meter struct {
	Meter             metric.Meter
	Counters          sync.Map
	UpDownSumObserver sync.Map
	ValueObservers    sync.Map
	CounterObservers  sync.Map
	Histograms        sync.Map
}

// TODO: remove for v5 release
type LegacyMetricConfig struct {
	Type string
}

func (c *MetricConfig) SetLegacyConfig(lc *LegacyMetricConfig) {
	typ := c.Exporter.Type
	if lc == nil || !typ.isNone() {
		return
	}
	if lc.Type == "otel" {
		c.Exporter.Type = ExporterTypePrometheus
	}
}

var hasPrometheusExporter bool

func (m *Meter) GetExporter() http.Handler {
	if hasPrometheusExporter {
		return promhttp.Handler()
	}
	return http.NotFoundHandler()
}

func (m *Meter) RegisterCounter(name, description string) error {
	if _, exists := m.Counters.Load(name); exists {
		return nil
	}
	counter, err := m.Meter.Int64Counter(name, metric.WithDescription(description))
	if err != nil {
		return err
	}
	m.Counters.Store(name, counter)
	return nil
}

func (m *Meter) AddCount(ctx context.Context, name string, value int64, labels map[string]attribute.Value) error {
	counter, exists := m.Counters.Load(name)
	if !exists {
		return zerrors.ThrowNotFound(nil, "METER-4u8fs", "Errors.Metrics.Counter.NotFound")
	}
	counter.(metric.Int64Counter).Add(ctx, value, MapToAddOption(labels)...)
	return nil
}

func (m *Meter) AddHistogramMeasurement(ctx context.Context, name string, value float64, labels map[string]attribute.Value) error {
	histogram, exists := m.Histograms.Load(name)
	if !exists {
		return zerrors.ThrowNotFound(nil, "METER-5wwb1", "Errors.Metrics.Histogram.NotFound")
	}
	histogram.(metric.Float64Histogram).Record(ctx, value, MapToRecordOption(labels)...)
	return nil
}

func (m *Meter) RegisterHistogram(name, description, unit string, buckets []float64) error {
	if _, exists := m.Histograms.Load(name); exists {
		return nil
	}

	histogram, err := m.Meter.Float64Histogram(name,
		metric.WithDescription(description),
		metric.WithUnit(unit),
		metric.WithExplicitBucketBoundaries(buckets...),
	)
	if err != nil {
		return err
	}

	m.Histograms.Store(name, histogram)
	return nil
}

func (m *Meter) RegisterUpDownSumObserver(name, description string, callbackFunc metric.Int64Callback) error {
	if _, exists := m.UpDownSumObserver.Load(name); exists {
		return nil
	}

	counter, err := m.Meter.Int64ObservableUpDownCounter(name, metric.WithInt64Callback(callbackFunc), metric.WithDescription(description))
	if err != nil {
		return err
	}

	m.UpDownSumObserver.Store(name, counter)
	return nil
}

func (m *Meter) RegisterValueObserver(name, description string, callbackFunc metric.Int64Callback) error {
	if _, exists := m.UpDownSumObserver.Load(name); exists {
		return nil
	}

	gauge, err := m.Meter.Int64ObservableGauge(name, metric.WithInt64Callback(callbackFunc), metric.WithDescription(description))
	if err != nil {
		return err
	}

	m.UpDownSumObserver.Store(name, gauge)
	return nil
}

func (m *Meter) RegisterCounterObserver(name, description string, callbackFunc metric.Int64Callback) error {
	if _, exists := m.CounterObservers.Load(name); exists {
		return nil
	}

	counter, err := m.Meter.Int64ObservableCounter(name, metric.WithInt64Callback(callbackFunc), metric.WithDescription(description))
	if err != nil {
		return err
	}

	m.CounterObservers.Store(name, counter)
	return nil
}

func MapToAddOption(labels map[string]attribute.Value) []metric.AddOption {
	return []metric.AddOption{metric.WithAttributes(labelsToAttributes(labels)...)}
}

func MapToRecordOption(labels map[string]attribute.Value) []metric.RecordOption {
	return []metric.RecordOption{metric.WithAttributes(labelsToAttributes(labels)...)}
}

func labelsToAttributes(labels map[string]attribute.Value) []attribute.KeyValue {
	if labels == nil {
		return nil
	}
	attributes := make([]attribute.KeyValue, 0, len(labels))
	for key, value := range labels {
		attributes = append(attributes, attribute.KeyValue{
			Key:   attribute.Key(key),
			Value: value,
		})
	}
	return attributes
}

func newMeterProvider(ctx context.Context, cfg MetricConfig, resource *resource.Resource) (_ *sdk_metric.MeterProvider, err error) {
	var readerOption sdk_metric.Option
	switch cfg.Exporter.Type {
	case ExporterTypeAuto:
		// autoexport delegates reader selection to the standard OTEL env vars.
		// We can't just call autoexport.NewMetricReader unconditionally because
		// autoexport defaults to "otlp" when OTEL_METRICS_EXPORTER is unset, and
		// the OTLP exporter silently points at localhost:4318 even with no env
		// vars configured. That would cause every ZITADEL instance to start
		// attempting OTLP connections after upgrading, spamming logs with
		// connection errors.
		//
		// This guard is a heuristic: we check the env vars that realistically
		// indicate someone has intentionally configured OTEL export. It does not
		// cover every possible OTLP env var (e.g. OTEL_EXPORTER_OTLP_HEADERS or
		// OTEL_EXPORTER_OTLP_CERTIFICATE on their own), but those vars are
		// meaningless without an endpoint or exporter type being set too.
		if os.Getenv("OTEL_METRICS_EXPORTER") != "" ||
			os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") != "" ||
			os.Getenv("OTEL_EXPORTER_OTLP_METRICS_ENDPOINT") != "" ||
			os.Getenv("OTEL_EXPORTER_OTLP_PROTOCOL") != "" ||
			os.Getenv("OTEL_EXPORTER_OTLP_METRICS_PROTOCOL") != "" {
			var reader sdk_metric.Reader
			reader, err = autoexport.NewMetricReader(ctx)
			if err == nil && !autoexport.IsNoneMetricReader(reader) {
				readerOption = sdk_metric.WithReader(reader)
			}
		}
	case ExporterTypeUnspecified, ExporterTypeNone:
		// no reader option
	case ExporterTypeStdOut, ExporterTypeStdErr:
		readerOption, err = metricStdOutOption(cfg.Exporter)
	case ExporterTypeGRPC:
		readerOption, err = metricGrpcOption(ctx, cfg.Exporter)
	case ExporterTypeHTTP:
		readerOption, err = metricHttpOption(ctx, cfg.Exporter)
	case ExporterTypeGoogle:
		readerOption, err = metricGoogleOption(cfg.Exporter)
	case ExporterTypePrometheus:
		readerOption, err = metricPrometheusOption()
	default:
		err = errExporterType(cfg.Exporter.Type, "metrics")
	}
	if err != nil {
		return nil, fmt.Errorf("meter reader: %w", err)
	}

	opts := []sdk_metric.Option{
		sdk_metric.WithResource(resource),
		sdk_metric.WithView(metricView(cfg.DropInstruments)),
	}
	if readerOption != nil {
		opts = append(opts, readerOption)
	}
	meterProvider := sdk_metric.NewMeterProvider(opts...)
	return meterProvider, nil
}

// metricView combines all rules into a single view, so that at most one rule
// applies to an instrument and the first matching rule wins. The SDK would
// otherwise create a stream for every matching view, so the drop rules would
// interfere with the attribute filter.
func metricView(dropInstruments []string) sdk_metric.View {
	views := make([]sdk_metric.View, 0, len(dropInstruments)+1)
	for _, name := range dropInstruments {
		if name == "" {
			continue
		}
		views = append(views, sdk_metric.NewView(
			sdk_metric.Instrument{Name: name},
			sdk_metric.Stream{Aggregation: sdk_metric.AggregationDrop{}},
		))
	}
	views = append(views, httpMetricView)
	return func(instrument sdk_metric.Instrument) (sdk_metric.Stream, bool) {
		for _, view := range views {
			if stream, ok := view(instrument); ok {
				return stream, true
			}
		}
		return sdk_metric.Stream{}, false
	}
}

// httpMetricView filters the attributes of the otelhttp metrics. It matches the whole
// otelhttp scope, so it would also apply to client metrics from otelhttp.Transport;
// today only the server handler records into it.
// otelhttp records the stable HTTP semantic conventions (http.request.method,
// http.response.status_code), so the former allow list of the old names
// (http.method, http.status_code, http.target) matched nothing and removed every attribute.
// server.address is left out on purpose: it is the client-supplied Host header
// and would give one series per requested domain.
var httpMetricView = sdk_metric.NewView(
	sdk_metric.Instrument{
		Scope: instrumentation.Scope{Name: otelhttp.ScopeName},
	},
	sdk_metric.Stream{
		AttributeFilter: attribute.NewAllowKeysFilter(
			"http.request.method",
			"http.response.status_code",
			"http.route",
		),
	},
)

func metricStdOutOption(cfg ExporterConfig) (sdk_metric.Option, error) {
	options := []stdoutmetric.Option{
		stdoutmetric.WithPrettyPrint(),
	}
	if cfg.Type == ExporterTypeStdErr {
		options = append(options, stdoutmetric.WithWriter(os.Stderr))
	}
	exporter, err := stdoutmetric.New(options...)
	if err != nil {
		return nil, err
	}
	return sdk_metric.WithReader(
		sdk_metric.NewPeriodicReader(
			exporter,
			sdk_metric.WithInterval(cfg.BatchDuration),
		),
	), nil
}

func metricGrpcOption(ctx context.Context, cfg ExporterConfig) (sdk_metric.Option, error) {
	var grpcOpts []otlpmetricgrpc.Option
	if cfg.Endpoint != "" {
		grpcOpts = append(grpcOpts, otlpmetricgrpc.WithEndpoint(cfg.Endpoint))
	}
	if cfg.Insecure {
		grpcOpts = append(grpcOpts, otlpmetricgrpc.WithInsecure())
	}

	exporter, err := otlpmetricgrpc.New(ctx, grpcOpts...)
	if err != nil {
		return nil, err
	}
	return sdk_metric.WithReader(
		sdk_metric.NewPeriodicReader(
			exporter,
			sdk_metric.WithInterval(cfg.BatchDuration),
		),
	), nil
}

func metricHttpOption(ctx context.Context, cfg ExporterConfig) (sdk_metric.Option, error) {
	var httpOpts []otlpmetrichttp.Option
	if cfg.Endpoint != "" {
		httpOpts = append(httpOpts, otlpmetrichttp.WithEndpoint(cfg.Endpoint))
	}
	if cfg.Insecure {
		httpOpts = append(httpOpts, otlpmetrichttp.WithInsecure())
	}

	exporter, err := otlpmetrichttp.New(ctx, httpOpts...)
	if err != nil {
		return nil, err
	}
	return sdk_metric.WithReader(
		sdk_metric.NewPeriodicReader(
			exporter,
			sdk_metric.WithInterval(cfg.BatchDuration),
		),
	), nil
}

func metricGoogleOption(cfg ExporterConfig) (sdk_metric.Option, error) {
	exporter, err := google_metric.New(
		google_metric.WithProjectID(cfg.GoogleProjectID),
	)
	if err != nil {
		return nil, err
	}
	return sdk_metric.WithReader(
		sdk_metric.NewPeriodicReader(
			exporter,
			sdk_metric.WithInterval(cfg.BatchDuration),
		),
	), nil
}

func metricPrometheusOption() (sdk_metric.Option, error) {
	prom, err := prometheus.New(prometheus.WithoutScopeInfo())
	if err != nil {
		return nil, err
	}
	hasPrometheusExporter = true
	return sdk_metric.WithReader(prom), nil
}
