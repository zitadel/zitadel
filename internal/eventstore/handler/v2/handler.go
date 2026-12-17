package handler

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"maps"
	"math/rand"
	"slices"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/rs/xid"
	"github.com/shopspring/decimal"
	"github.com/zitadel/sloggcp"

	"github.com/zitadel/zitadel/backend/v3/instrumentation/logging"
	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/api/call"
	"github.com/zitadel/zitadel/internal/database"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/migration"
	"github.com/zitadel/zitadel/internal/repository/instance"
	"github.com/zitadel/zitadel/internal/repository/pseudo"
	"github.com/zitadel/zitadel/internal/zerrors"
)

type EventStore interface {
	InstanceIDs(ctx context.Context, query *eventstore.SearchQueryBuilder) ([]string, error)
	FilterToQueryReducer(ctx context.Context, reducer eventstore.QueryReducer) error
	Filter(ctx context.Context, queryFactory *eventstore.SearchQueryBuilder) ([]eventstore.Event, error)
	Push(ctx context.Context, cmds ...eventstore.Command) ([]eventstore.Event, error)
	FillFields(ctx context.Context, events ...eventstore.FillFieldsEvent) error
}

type Config struct {
	Client     *database.DB
	Eventstore EventStore

	BulkLimit           uint16
	RequeueEvery        time.Duration
	RetryFailedAfter    time.Duration
	TransactionDuration time.Duration
	MaxFailureCount     uint8

	TriggerWithoutEvents Reduce

	// RunOutsideWorkerPool executes triggers in the calling goroutine. Handlers
	// that synchronously trigger other projections must not occupy a shared worker
	// while waiting for those projections to finish.
	RunOutsideWorkerPool bool

	ActiveInstancer interface {
		ActiveInstances() []string
	}
	SkipInstanceIDs []string

	// FilterOffsetIsCursor is true when setup 77 is stored as done (filter_offset holds events2.in_tx_order).
	FilterOffsetIsCursor bool
}

type Handler struct {
	client     *database.DB
	projection Projection

	es         EventStore
	bulkLimit  uint16
	eventTypes map[eventstore.AggregateType][]eventstore.EventType

	maxFailureCount  uint8
	retryFailedAfter time.Duration
	requeueEvery     time.Duration
	txDuration       time.Duration
	now              nowFunc
	queryGlobal      bool

	triggeredInstancesSync sync.Map

	triggerWithoutEvents Reduce
	cacheInvalidations   []func(ctx context.Context, aggregates []*eventstore.Aggregate)
	runOutsideWorkerPool bool

	queryInstances func() ([]string, error)

	metrics *ProjectionMetrics

	skipInstanceIDs []string

	filterOffsetIsCursor bool
}

var _ migration.Migration = (*Handler)(nil)

// Execute implements migration.Migration.
func (h *Handler) Execute(ctx context.Context, startedEvent eventstore.Event) error {
	start := time.Now()
	ctx = logging.With(ctx, "projection", h.ProjectionName())
	logging.Info(ctx, "projection starts prefilling")
	logTicker := time.NewTicker(30 * time.Second)
	go func() {
		for range logTicker.C {
			logging.Info(ctx, "projection is prefilling")
		}
	}()

	instanceIDs, err := h.existingInstances(ctx)
	if err != nil {
		return err
	}

	// default amount of workers is 10
	workerCount := 10

	if h.client.DB.Stats().MaxOpenConnections > 0 {
		workerCount = h.client.DB.Stats().MaxOpenConnections / 4
	}
	// ensure that at least one worker is active
	if workerCount == 0 {
		workerCount = 1
	}
	// spawn less workers if not all workers needed
	if workerCount > len(instanceIDs) {
		workerCount = len(instanceIDs)
	}

	instances := make(chan string, workerCount)
	var wg sync.WaitGroup
	wg.Add(workerCount)
	for i := 0; i < workerCount; i++ {
		go h.executeInstances(ctx, instances, startedEvent, &wg)
	}

	for _, instance := range instanceIDs {
		instances <- instance
	}

	close(instances)
	wg.Wait()

	logTicker.Stop()
	logging.Info(ctx, "projections ended prefilling", "took", time.Since(start))
	return nil
}

func (h *Handler) executeInstances(ctx context.Context, instances <-chan string, startedEvent eventstore.Event, wg *sync.WaitGroup) {
	for instance := range instances {
		h.triggerInstances(ctx, []string{instance}, WithMaxPosition(startedEvent.Position()))
	}
	wg.Done()
}

// String implements migration.Migration.
func (h *Handler) String() string {
	return h.ProjectionName()
}

// nowFunc makes [time.Now] mockable
type nowFunc func() time.Time

type Projection interface {
	Name() string
	Reducers() []AggregateReducer
}

type GlobalProjection interface {
	Projection
	FilterGlobalEvents()
}

func NewHandler(
	ctx context.Context,
	config *Config,
	projection Projection,
) *Handler {
	aggregates := make(map[eventstore.AggregateType][]eventstore.EventType, len(projection.Reducers()))
	for _, reducer := range projection.Reducers() {
		eventTypes := make([]eventstore.EventType, len(reducer.EventReducers))
		for i, eventReducer := range reducer.EventReducers {
			eventTypes[i] = eventReducer.Event
		}
		if _, ok := aggregates[reducer.Aggregate]; ok {
			aggregates[reducer.Aggregate] = append(aggregates[reducer.Aggregate], eventTypes...)
			continue
		}
		aggregates[reducer.Aggregate] = eventTypes
	}

	metrics := NewProjectionMetrics(ctx)

	handler := &Handler{
		projection:             projection,
		client:                 config.Client,
		es:                     config.Eventstore,
		bulkLimit:              config.BulkLimit,
		eventTypes:             aggregates,
		requeueEvery:           config.RequeueEvery,
		now:                    time.Now,
		maxFailureCount:        config.MaxFailureCount,
		retryFailedAfter:       config.RetryFailedAfter,
		triggeredInstancesSync: sync.Map{},
		triggerWithoutEvents:   config.TriggerWithoutEvents,
		runOutsideWorkerPool:   config.RunOutsideWorkerPool,
		txDuration:             config.TransactionDuration,
		queryInstances: func() ([]string, error) {
			if config.ActiveInstancer != nil {
				return config.ActiveInstancer.ActiveInstances(), nil
			}
			return nil, nil
		},
		metrics:              metrics,
		skipInstanceIDs:      config.SkipInstanceIDs,
		filterOffsetIsCursor: config.FilterOffsetIsCursor,
	}

	if _, ok := projection.(GlobalProjection); ok {
		handler.queryGlobal = true
	}

	return handler
}

func (h *Handler) Start(ctx context.Context) {
	ctx = logging.NewCtx(ctx, logging.StreamEventHandler, slog.String("projection", h.ProjectionName()))
	go h.schedule(ctx)
	if h.triggerWithoutEvents != nil {
		return
	}
	go h.subscribe(ctx)
}

type checkInit struct {
	didInit        bool
	projectionName string
}

// AppendEvents implements eventstore.QueryReducer.
func (ci *checkInit) AppendEvents(...eventstore.Event) {
	ci.didInit = true
}

// Query implements eventstore.QueryReducer.
func (ci *checkInit) Query() *eventstore.SearchQueryBuilder {
	return eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		Limit(1).
		InstanceID("").
		AddQuery().
		AggregateTypes(migration.SystemAggregate).
		AggregateIDs(migration.SystemAggregateID).
		EventTypes(migration.DoneType).
		EventData(map[string]interface{}{
			"name": ci.projectionName,
		}).
		Builder()
}

// Reduce implements eventstore.QueryReducer.
func (*checkInit) Reduce() error {
	return nil
}

var _ eventstore.QueryReducer = (*checkInit)(nil)

func (h *Handler) didInitialize(ctx context.Context) bool {
	initiated := checkInit{
		projectionName: h.ProjectionName(),
	}
	err := h.es.FilterToQueryReducer(ctx, &initiated)
	if err != nil {
		return false
	}
	return initiated.didInit
}

func (h *Handler) schedule(ctx context.Context) {
	//  start the projection and its configured `RequeueEvery`
	reset := randomizeStart(0, h.requeueEvery.Seconds())
	if !h.didInitialize(ctx) {
		reset = randomizeStart(0, 0.5)
	}
	t := time.NewTimer(reset)

	for {
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case <-t.C:
			jobCtx := logging.With(ctx, "job_id", xid.New(), "invoker", "schedule")
			instances, err := h.queryInstances()
			if err != nil {
				logging.Debug(jobCtx, "unable to query instances", "err", err)
			}
			h.triggerInstances(call.WithTimestamp(jobCtx), instances)
			t.Reset(h.requeueEvery)
		}
	}
}

func (h *Handler) triggerInstances(ctx context.Context, instances []string, triggerOpts ...TriggerOpt) {
	for _, instance := range instances {
		instanceCtx := authz.WithInstanceID(ctx, instance)

		_, err := h.Trigger(instanceCtx, triggerOpts...)
		// retry failed triggers, except after a recovered panic: it is a bug which would fail every retry
		// and starve the following instances, so the next scheduled run tries it again.
		// A reducer or statement panic below MaxFailureCount is wrapped in an executionError and is retried,
		// so its failure count reaches the max and the event is skipped.
		for ; err != nil && (!zerrors.IsRecovered(err) || errors.Is(err, &executionError{})); _, err = h.Trigger(instanceCtx, triggerOpts...) {
			logging.Debug(instanceCtx, "trigger failed", "err", err)
			time.Sleep(h.retryFailedAfter)
		}
	}
}

func randomizeStart(min, maxSeconds float64) time.Duration {
	d := min + rand.Float64()*(maxSeconds-min)
	return time.Duration(d*1000) * time.Millisecond
}

func (h *Handler) subscribe(ctx context.Context) {
	defer logging.Info(ctx, "handler has shutdown")
	queue := make(chan eventstore.Event, 100)
	subscription := eventstore.SubscribeEventTypes(queue, h.eventTypes)
	for {
		select {
		case <-ctx.Done():
			subscription.Unsubscribe()
			return
		case event := <-queue:
			events := checkAdditionalEvents(queue, event)
			solvedInstances := make([]string, 0, len(events))
			queueCtx := call.WithTimestamp(ctx)
			queueCtx = logging.With(queueCtx, "job_id", xid.New(), "invoker", "subscribe")
			for _, e := range events {
				if slices.Contains(solvedInstances, e.Aggregate().InstanceID) {
					continue
				}
				queueCtx = authz.WithInstanceID(queueCtx, e.Aggregate().InstanceID)
				if _, err := h.Trigger(queueCtx); err != nil {
					logging.Warn(queueCtx, "trigger of queued event failed", "err", err)
					continue
				}
				solvedInstances = append(solvedInstances, e.Aggregate().InstanceID)
			}
		}
	}
}

func checkAdditionalEvents(eventQueue chan eventstore.Event, event eventstore.Event) []eventstore.Event {
	events := make([]eventstore.Event, 1)
	events[0] = event
	for {
		wait := time.NewTimer(1 * time.Millisecond)
		select {
		case event := <-eventQueue:
			events = append(events, event)
		case <-wait.C:
			return events
		}
	}
}

type existingInstances []string

// AppendEvents implements eventstore.QueryReducer.
func (ai *existingInstances) AppendEvents(events ...eventstore.Event) {
	for _, event := range events {
		switch event.Type() {
		case instance.InstanceAddedEventType:
			*ai = append(*ai, event.Aggregate().InstanceID)
		case instance.InstanceRemovedEventType:
			*ai = slices.DeleteFunc(*ai, func(s string) bool {
				return s == event.Aggregate().InstanceID
			})
		}
	}
}

// Query implements eventstore.QueryReducer.
func (*existingInstances) Query() *eventstore.SearchQueryBuilder {
	return eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		AddQuery().
		AggregateTypes(instance.AggregateType).
		EventTypes(
			instance.InstanceAddedEventType,
			instance.InstanceRemovedEventType,
		).
		Builder()
}

// Reduce implements eventstore.QueryReducer.
// reduce is not used as events are reduced during AppendEvents
func (*existingInstances) Reduce() error {
	return nil
}

var _ eventstore.QueryReducer = (*existingInstances)(nil)

func (h *Handler) existingInstances(ctx context.Context) ([]string, error) {
	ai := existingInstances{}
	if err := h.es.FilterToQueryReducer(ctx, &ai); err != nil {
		return nil, err
	}

	return ai, nil
}

type triggerConfig struct {
	awaitRunning bool
	maxPosition  decimal.Decimal
	minPosition  decimal.Decimal
}

type TriggerOpt func(conf *triggerConfig)

// WithAwaitRunning instructs the projection to wait until previous triggers within the same container are finished
// If multiple containers are involved, we do not await them to finish. If another container is currently projecting the trigger is skipped.
// The reason is that we do not want to cause potential database connection exhaustion.
func WithAwaitRunning() TriggerOpt {
	return func(conf *triggerConfig) {
		conf.awaitRunning = true
	}
}

func WithMaxPosition(position decimal.Decimal) TriggerOpt {
	return func(conf *triggerConfig) {
		conf.maxPosition = position
	}
}

func WithMinPosition(position decimal.Decimal) TriggerOpt {
	return func(conf *triggerConfig) {
		conf.minPosition = position
	}
}

var (
	queue      chan func()
	queueStart sync.Once
)

func StartWorkerPool(count uint16) {
	queueStart.Do(func() {
		queue = make(chan func())

		for range count {
			go worker()
		}
	})
}

func worker() {
	for {
		processEvents, ok := <-queue
		if !ok {
			return
		}
		processEvents()
	}
}

// safeProcessEvents calls processEvents and converts a panic into an error.
// The workers are shared by all projections of the process,
// a panic which is not recovered here would terminate the whole process.
func safeProcessEvents(ctx context.Context, config *triggerConfig, processEvents func(context.Context, *triggerConfig) (bool, error)) (additionalIteration bool, err error) {
	defer func() {
		if rec := recover(); rec != nil {
			err = recovered(ctx, rec)
		}
	}()
	return processEvents(ctx, config)
}

func (h *Handler) triggerIteration(ctx context.Context, config *triggerConfig, processEvents func(context.Context, *triggerConfig) (bool, error)) (additionalIteration bool, err error) {
	if h.runOutsideWorkerPool {
		return safeProcessEvents(ctx, config, processEvents)
	}

	done := make(chan struct{})
	select {
	case queue <- func() {
		defer close(done)
		additionalIteration, err = safeProcessEvents(ctx, config, processEvents)
	}:
		// Once accepted, wait for processing to finish before releasing the instance
		// lock, even if the context is canceled while the worker is running.
		<-done
		return additionalIteration, err
	case <-ctx.Done():
		return false, ctx.Err()
	}
}

// recovered converts a recovered panic into an error and logs it at Alert.
// It must be called from the deferred function that recovered.
func recovered(ctx context.Context, rec any) error {
	err := zerrors.ThrowRecovered(rec)
	logging.Log(ctx, sloggcp.LevelAlert, "projection handler recovered from panic", "err", err)
	return err
}

// errorLevel logs recovered panics at Alert, like the API recover paths (#11713).
func errorLevel(err error) slog.Level {
	if zerrors.IsRecovered(err) {
		return sloggcp.LevelAlert
	}
	return slog.LevelError
}

func (h *Handler) Trigger(ctx context.Context, opts ...TriggerOpt) (_ context.Context, err error) {
	if slices.Contains(h.skipInstanceIDs, authz.GetInstance(ctx).InstanceID()) {
		return call.ResetTimestamp(ctx), nil
	}
	config := new(triggerConfig)
	for _, opt := range opts {
		opt(config)
	}

	cancel := h.lockInstance(ctx, config)
	if cancel == nil {
		return call.ResetTimestamp(ctx), nil
	}
	defer cancel()

	for i := 0; ; i++ {
		var additionalIteration bool
		additionalIteration, err = h.triggerIteration(ctx, config, h.processEvents)
		logging.Debug(ctx, "trigger iteration", "iteration", i)
		if !additionalIteration || err != nil {
			return call.ResetTimestamp(ctx), err
		}
	}
}

// RegisterCacheInvalidation registers a function to be called when a cache needs to be invalidated.
// In order to avoid race conditions, this method must be called before [Handler.Start] is called.
func (h *Handler) RegisterCacheInvalidation(invalidate func(ctx context.Context, aggregates []*eventstore.Aggregate)) {
	h.cacheInvalidations = append(h.cacheInvalidations, invalidate)
}

// lockInstance tries to lock the instance.
// If the instance is already locked from another process no cancel function is returned
// the instance can be skipped then
// If the instance is locked, an unlock deferrable function is returned
func (h *Handler) lockInstance(ctx context.Context, config *triggerConfig) func() {
	instanceID := authz.GetInstance(ctx).InstanceID()

	// Check that the instance has a lock
	instanceLock, _ := h.triggeredInstancesSync.LoadOrStore(instanceID, make(chan bool, 1))

	// in case we don't want to wait for a running trigger / lock (e.g. spooler),
	// we can directly return if we cannot lock
	if !config.awaitRunning {
		select {
		case instanceLock.(chan bool) <- true:
			return func() {
				<-instanceLock.(chan bool)
			}
		default:
			return nil
		}
	}

	// in case we want to wait for a running trigger / lock (e.g. query),
	// we try to lock as long as the context is not canceled
	select {
	case instanceLock.(chan bool) <- true:
		return func() {
			<-instanceLock.(chan bool)
		}
	case <-ctx.Done():
		return nil
	}
}

func (h *Handler) processEvents(ctx context.Context, config *triggerConfig) (additionalIteration bool, err error) {
	defer func() {
		pgErr := new(pgconn.PgError)
		if errors.As(err, &pgErr) {
			// error returned if the row is currently locked by another connection
			if pgErr.Code == "55P03" {
				logging.WithError(ctx, err).Info("another handler is already updating this projection")
				err = nil
				additionalIteration = false
			}
		}
	}()

	txCtx := ctx
	if h.txDuration > 0 {
		var cancel, cancelTx func()
		// add 100ms to store current state if iteration takes too long
		txCtx, cancelTx = context.WithTimeout(ctx, h.txDuration+100*time.Millisecond)
		defer cancelTx()
		ctx, cancel = context.WithTimeout(ctx, h.txDuration)
		defer cancel()
	}

	start := time.Now()

	tx, err := h.client.BeginTx(txCtx, nil)
	if err != nil {
		return false, err
	}
	defer func() {
		if rec := recover(); rec != nil {
			err = recovered(ctx, rec)
		}
		if err != nil && !errors.Is(err, &executionError{}) {
			rollbackErr := tx.Rollback()
			logging.OnError(ctx, rollbackErr).Error("unable to rollback tx")
			return
		}
		commitErr := tx.Commit()
		if !errors.Is(commitErr, sql.ErrTxDone) {
			err = commitErr
		}
	}()

	var hasLocked bool
	if config.awaitRunning {
		_, err = tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", h.ProjectionName(), authz.GetInstance(ctx).InstanceID())
		hasLocked = true
	} else {
		err = tx.QueryRowContext(ctx, "SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2))", h.ProjectionName(), authz.GetInstance(ctx).InstanceID()).Scan(&hasLocked)
	}
	if err != nil {
		return false, err
	}
	if !hasLocked {
		logging.Info(ctx, "another handler is already updating this projection")
		return false, nil
	}

	currentState, err := h.currentState(ctx, tx)
	if err != nil {
		return additionalIteration, err
	}
	if !config.maxPosition.IsZero() && currentState.cursor.Position.GreaterThanOrEqual(config.maxPosition) {
		return false, nil
	}

	var statements []*Statement
	statements, additionalIteration, err = h.generateStatements(ctx, tx, currentState, config.minPosition)
	if err != nil {
		return additionalIteration, err
	}

	defer func() {
		// a panic is seen here first: convert it, so the metrics count a failure
		// and the tx defer rolls back instead of committing a partial iteration.
		if rec := recover(); rec != nil {
			err = recovered(ctx, rec)
		} else {
			commitErr := tx.Commit()
			if err == nil {
				err = commitErr
			}
		}

		h.metrics.ProjectionEventsProcessed(ctx, h.ProjectionName(), int64(len(statements)), err == nil)

		if err == nil && currentState.cursor.AggregateID != "" && len(statements) > 0 {
			// Don't update projection timing or latency unless we successfully processed events
			h.metrics.ProjectionUpdateTiming(ctx, h.ProjectionName(), float64(time.Since(start).Seconds()))
			h.metrics.ProjectionStateLatency(ctx, h.ProjectionName(), time.Since(currentState.eventTimestamp).Seconds())

			h.invalidateCaches(ctx, aggregatesFromStatements(statements))
		}
	}()

	if len(statements) == 0 {
		err = h.setState(ctx, tx, currentState)
		return additionalIteration, err
	}

	lastProcessedIndex, err := h.executeStatements(ctx, tx, statements)
	logging.OnError(ctx, err).Debug("execution of statements failed", "lastProcessedIndex", lastProcessedIndex)
	if lastProcessedIndex < 0 {
		return false, err
	}

	currentState.applyStatement(statements[lastProcessedIndex])

	setStateErr := h.setState(ctx, tx, currentState)
	if setStateErr != nil {
		err = setStateErr
	}

	return additionalIteration, err
}

func (h *Handler) generateStatements(ctx context.Context, tx *sql.Tx, currentState *state, minPosition decimal.Decimal) (_ []*Statement, additionalIteration bool, err error) {
	if h.triggerWithoutEvents != nil {
		stmt, err := h.triggerWithoutEvents(pseudo.NewScheduledEvent(ctx, time.Now(), currentState.instanceID))
		if err != nil {
			return nil, false, err
		}
		return []*Statement{stmt}, false, nil
	}

	events, err := h.es.Filter(ctx, h.eventQuery(currentState, minPosition).SetTx(tx))
	if err != nil {
		logging.WithError(ctx, err).Debug("filter eventstore failed")
		return nil, false, err
	}
	eventAmount := len(events)

	statements, err := h.eventsToStatements(ctx, tx, events, currentState, minPosition)
	if err != nil || len(statements) == 0 {
		return nil, false, err
	}

	additionalIteration = eventAmount == int(h.bulkLimit)

	return statements, additionalIteration, nil
}

func (h *Handler) executeStatements(ctx context.Context, tx *sql.Tx, statements []*Statement) (lastProcessedIndex int, err error) {
	lastProcessedIndex = -1

	for i, statement := range statements {
		select {
		case <-ctx.Done():
			return lastProcessedIndex, ctx.Err()
		default:
			err := h.executeStatement(ctx, tx, statement)
			if err != nil {
				return lastProcessedIndex, err
			}
			lastProcessedIndex = i
		}
	}
	return lastProcessedIndex, nil
}

func (h *Handler) executeStatement(ctx context.Context, tx *sql.Tx, statement *Statement) (err error) {
	if statement.Execute == nil {
		return nil
	}

	_, err = tx.ExecContext(ctx, "SAVEPOINT exec_stmt")
	if err != nil {
		logging.WithError(ctx, err).Debug("create savepoint failed")
		return err
	}

	if err = h.safeExecute(ctx, tx, statement); err != nil {
		logging.Log(ctx, errorLevel(err), "statement execution failed", "err", err)

		_, rollbackErr := tx.ExecContext(ctx, "ROLLBACK TO SAVEPOINT exec_stmt")
		logging.OnError(ctx, rollbackErr).Debug("rollback to savepoint failed")

		shouldContinue := h.handleFailedStmt(ctx, tx, failureFromStatement(statement, err))
		if shouldContinue {
			return nil
		}

		return &executionError{parent: err}
	}

	return nil
}

// safeExecute executes the statement and converts a panic into an error.
// The failure is then handled like any other failed statement:
// it is stored as failed event and skipped as soon as the max failure count is reached.
func (h *Handler) safeExecute(ctx context.Context, tx *sql.Tx, statement *Statement) (err error) {
	defer func() {
		if rec := recover(); rec != nil {
			err = zerrors.ThrowRecovered(rec)
		}
	}()
	return statement.Execute(ctx, tx, h.projection.Name())
}

func (h *Handler) eventQuery(currentState *state, minPosition decimal.Decimal) *eventstore.SearchQueryBuilder {
	builder := eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		AwaitOpenTransactions().
		Limit(uint64(h.bulkLimit)).
		OrderAsc().
		InstanceID(currentState.instanceID)

	r := h.resumeFrom(currentState, minPosition)
	switch {
	case r.afterSortKey:
		builder = builder.AfterEventSortKey(currentState.cursor)
	case !r.position.IsZero():
		builder = builder.PositionAtLeast(r.position)
		if r.offset > 0 {
			builder = builder.Offset(r.offset)
		}
	}

	if h.queryGlobal {
		return builder
	}

	// OFFSET-compatible mode must use the same single-query filter as old binaries
	// so dual-written filter_offset counts match. Per-type scans stay on the cursor path.
	if !h.filterOffsetIsCursor {
		return h.eventQuerySingle(builder)
	}

	// Reading each event type separately keeps the cost of a batch bounded by the bulk limit.
	// A single query for all event types must read every matching event after the position before it can sort and limit them,
	// so a projection that falls behind would get slower the further behind it is.
	// Handlers which subscribe to all events of an aggregate (no event types) keep the single query.
	if !slices.ContainsFunc(slices.Collect(maps.Values(h.eventTypes)), func(eventTypes []eventstore.EventType) bool { return len(eventTypes) == 0 }) {
		builder = builder.ScanEventTypesSeparately()
		for _, aggregate := range slices.Sorted(maps.Keys(h.eventTypes)) {
			builder = builder.AddQuery().AggregateTypes(aggregate).EventTypes(h.eventTypes[aggregate]...).Builder()
		}
		return builder
	}

	return h.eventQuerySingle(builder)
}

func (h *Handler) eventQuerySingle(builder *eventstore.SearchQueryBuilder) *eventstore.SearchQueryBuilder {
	aggregateTypes := make([]eventstore.AggregateType, 0, len(h.eventTypes))
	eventTypes := make([]eventstore.EventType, 0, len(h.eventTypes))
	for aggregate, events := range h.eventTypes {
		aggregateTypes = append(aggregateTypes, aggregate)
		eventTypes = append(eventTypes, events...)
	}
	return builder.AddQuery().AggregateTypes(aggregateTypes...).EventTypes(eventTypes...).Builder()
}

// ProjectionName returns the name of the underlying projection.
func (h *Handler) ProjectionName() string {
	return h.projection.Name()
}

func (h *Handler) invalidateCaches(ctx context.Context, aggregates []*eventstore.Aggregate) {
	if len(h.cacheInvalidations) == 0 {
		return
	}

	var wg sync.WaitGroup
	wg.Add(len(h.cacheInvalidations))

	for _, invalidate := range h.cacheInvalidations {
		go func(invalidate func(context.Context, []*eventstore.Aggregate)) {
			defer wg.Done()
			invalidate(ctx, aggregates)
		}(invalidate)
	}
	wg.Wait()
}

// aggregatesFromStatements returns the unique aggregates from statements.
// Duplicate aggregates are omitted.
func aggregatesFromStatements(statements []*Statement) []*eventstore.Aggregate {
	aggregates := make([]*eventstore.Aggregate, 0, len(statements))
	for _, statement := range statements {
		if !slices.ContainsFunc(aggregates, func(aggregate *eventstore.Aggregate) bool {
			return *statement.Aggregate == *aggregate
		}) {
			aggregates = append(aggregates, statement.Aggregate)
		}
	}
	return aggregates
}
