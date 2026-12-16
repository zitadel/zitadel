// Package instancepurge erases all data of removed instances whose purge was requested
// (see [command.Commands.PurgeInstance]).
package instancepurge

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/robfig/cron/v3"
	"github.com/shopspring/decimal"
	"github.com/zitadel/logging"

	"github.com/zitadel/zitadel/internal/database"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/queue"
	"github.com/zitadel/zitadel/internal/repository/instance"
	"github.com/zitadel/zitadel/internal/v2/system"
	"github.com/zitadel/zitadel/internal/zerrors"
)

const (
	QueueName = "instance_purge"

	eventsTable = "eventstore.events2"
)

// purgedSchemasList contains the schemas in which every table with an instance_id column is cleared.
// The relational schema (zitadel) is handled by deleting the instance row, which cascades.
// The list is a constant and therefore safe to be inlined into the query.
const purgedSchemasList = `'eventstore', 'projections', 'auth', 'adminapi', 'logstore', 'system'`

var _ river.Worker[*PurgeJob] = (*Worker)(nil)

// PurgeJob is the periodic job which processes all requested purges.
type PurgeJob struct{}

func (*PurgeJob) Kind() string {
	return "instance_purge"
}

type Worker struct {
	river.WorkerDefaults[*PurgeJob]

	es     *eventstore.Eventstore
	db     *database.DB
	config *Config
	now    func() time.Time
}

// Register implements the [queue.Worker] interface.
func (w *Worker) Register(workers *river.Workers, queues map[string]river.QueueConfig) {
	river.AddWorker[*PurgeJob](workers, w)
	queues[QueueName] = river.QueueConfig{
		// purges run one after the other to limit the load on the database
		MaxWorkers: 1,
	}
}

// Work implements the [river.Worker] interface.
func (w *Worker) Work(ctx context.Context, _ *river.Job[*PurgeJob]) error {
	pending := new(pendingPurges)
	if err := w.es.FilterToQueryReducer(ctx, pending); err != nil {
		return err
	}
	for _, instanceID := range pending.instanceIDs() {
		if err := ctx.Err(); err != nil {
			return err
		}
		done, err := w.purge(ctx, instanceID)
		if err != nil {
			logging.WithFields("instance", instanceID).WithError(err).Error("instance purge failed")
			return err
		}
		if !done {
			logging.WithFields("instance", instanceID).Info("instance purge postponed, handlers have not processed the removal yet")
		}
	}
	return nil
}

// purge erases all data of the instance and writes the tombstone.
// It returns false if the purge has to wait for handlers to process the removal.
// The purge is idempotent: if it is interrupted, the next run continues where it stopped.
func (w *Worker) purge(ctx context.Context, instanceID string) (bool, error) {
	removed := &removedEvent{instanceID: instanceID}
	if err := w.es.FilterToQueryReducer(ctx, removed); err != nil {
		return false, err
	}
	// If no removed event is found, a previous run has already deleted the events.
	if removed.found {
		ready, err := w.handlersCaughtUp(ctx, instanceID, removed.position, removed.createdAt)
		if err != nil || !ready {
			return false, err
		}
	}

	if err := w.deleteRelationalInstance(ctx, instanceID); err != nil {
		return false, err
	}
	tables, err := w.tablesWithInstanceID(ctx)
	if err != nil {
		return false, err
	}
	for _, table := range tables {
		if err := w.deleteInBatches(ctx, table, instanceID); err != nil {
			return false, err
		}
	}

	systemCtx := system.PushContext(ctx)
	_, err = w.es.Push(systemCtx, system.NewInstancePurgedEvent(systemCtx, instanceID))
	if err != nil {
		return false, err
	}
	logging.WithFields("instance", instanceID).Info("instance purged")
	return true, nil
}

// handlersCaughtUp checks that every handler with a state for the instance processed the removed event.
// Handlers which do not subscribe to the removed event never reach its position,
// therefore the check gives up after [Config.HandlerCatchUpTimeout].
func (w *Worker) handlersCaughtUp(ctx context.Context, instanceID string, removedPosition decimal.Decimal, removedAt time.Time) (bool, error) {
	lagging := make([]string, 0)
	err := w.db.QueryContext(ctx,
		func(rows *sql.Rows) error {
			for rows.Next() {
				var name string
				if err := rows.Scan(&name); err != nil {
					return err
				}
				lagging = append(lagging, name)
			}
			return rows.Err()
		},
		`SELECT projection_name FROM projections.current_states WHERE instance_id = $1 AND ("position" IS NULL OR "position" < $2)`,
		instanceID, removedPosition,
	)
	if err != nil {
		return false, err
	}
	if len(lagging) == 0 {
		return true, nil
	}
	if w.now().Sub(removedAt) < w.config.HandlerCatchUpTimeout {
		return false, nil
	}
	logging.WithFields("instance", instanceID, "handlers", lagging).
		Warn("handlers did not process the instance removal within the catch up timeout, purging anyway")
	return true, nil
}

// deleteRelationalInstance deletes the instance in the relational tables, which cascades to its data.
func (w *Worker) deleteRelationalInstance(ctx context.Context, instanceID string) error {
	var exists bool
	err := w.db.QueryRowContext(ctx,
		func(row *sql.Row) error { return row.Scan(&exists) },
		`SELECT to_regclass('zitadel.instances') IS NOT NULL`,
	)
	if err != nil || !exists {
		return err
	}
	_, err = w.db.ExecContext(ctx, `DELETE FROM zitadel.instances WHERE id = $1`, instanceID)
	return err
}

// tablesWithInstanceID lists all tables of [purgedSchemasList] with an instance_id column.
// The events table is always returned last, so that an interrupted purge can still
// find the removed event and its handler states in the next run.
func (w *Worker) tablesWithInstanceID(ctx context.Context) ([]string, error) {
	tables := make([]string, 0)
	hasEvents := false
	err := w.db.QueryContext(ctx,
		func(rows *sql.Rows) error {
			for rows.Next() {
				var schema, table string
				if err := rows.Scan(&schema, &table); err != nil {
					return err
				}
				identifier := pgx.Identifier{schema, table}.Sanitize()
				if schema+"."+table == eventsTable {
					hasEvents = true
					continue
				}
				tables = append(tables, identifier)
			}
			return rows.Err()
		},
		`SELECT c.table_schema, c.table_name
		FROM information_schema.columns c
		JOIN information_schema.tables t
			ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.column_name = 'instance_id'
			AND t.table_type = 'BASE TABLE'
			AND c.table_schema IN (`+purgedSchemasList+`)
		ORDER BY c.table_schema, c.table_name`,
	)
	if err != nil {
		return nil, err
	}
	if hasEvents {
		tables = append(tables, pgx.Identifier{"eventstore", "events2"}.Sanitize())
	}
	return tables, nil
}

// deleteInBatches deletes the rows of the instance in short transactions to avoid long locks.
func (w *Worker) deleteInBatches(ctx context.Context, table, instanceID string) error {
	stmt := fmt.Sprintf(
		`DELETE FROM %[1]s WHERE instance_id = $1 AND ctid = ANY(ARRAY(SELECT ctid FROM %[1]s WHERE instance_id = $1 LIMIT $2))`,
		table,
	)
	for {
		result, err := w.db.ExecContext(ctx, stmt, instanceID, w.config.BatchSize)
		if err != nil {
			return zerrors.ThrowInternalf(err, "PURGE-x8Kd2a", "delete from %s failed", table)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return err
		}
		if affected == 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(w.config.BatchPause):
		}
	}
}

// pendingPurges reduces all purge events to the instances whose purge was requested but not done yet.
type pendingPurges struct {
	requested []string
	purged    map[string]bool
}

func (p *pendingPurges) Reduce() error { return nil }

func (p *pendingPurges) AppendEvents(events ...eventstore.Event) {
	if p.purged == nil {
		p.purged = make(map[string]bool)
	}
	for _, event := range events {
		switch e := event.(type) {
		case *system.InstancePurgeRequestedEvent:
			p.requested = append(p.requested, e.Aggregate().ID)
		case *system.InstancePurgedEvent:
			p.purged[e.Aggregate().ID] = true
		}
	}
}

func (p *pendingPurges) Query() *eventstore.SearchQueryBuilder {
	return eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		InstanceID(system.AggregateInstance).
		AddQuery().
		AggregateTypes(system.AggregateType).
		EventTypes(
			system.InstancePurgeRequestedType,
			system.InstancePurgedType,
		).
		Builder()
}

func (p *pendingPurges) instanceIDs() []string {
	ids := make([]string, 0, len(p.requested))
	seen := make(map[string]bool, len(p.requested))
	for _, id := range p.requested {
		if p.purged[id] || seen[id] {
			continue
		}
		seen[id] = true
		ids = append(ids, id)
	}
	return ids
}

// removedEvent finds the removed event of an instance.
type removedEvent struct {
	instanceID string

	found     bool
	position  decimal.Decimal
	createdAt time.Time
}

func (r *removedEvent) Reduce() error { return nil }

func (r *removedEvent) AppendEvents(events ...eventstore.Event) {
	for _, event := range events {
		if event.Type() != instance.InstanceRemovedEventType {
			continue
		}
		r.found = true
		r.position = event.Position()
		r.createdAt = event.CreatedAt()
	}
}

func (r *removedEvent) Query() *eventstore.SearchQueryBuilder {
	return eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		InstanceID(r.instanceID).
		AddQuery().
		AggregateTypes(instance.AggregateType).
		AggregateIDs(r.instanceID).
		EventTypes(instance.InstanceRemovedEventType).
		Builder()
}

// Register adds the purge worker to the queue.
// It must be called before the queue is started.
func Register(ctx context.Context, q *queue.Queue, es *eventstore.Eventstore, db *database.DB, config *Config) {
	if config == nil || !config.Enabled {
		return
	}
	q.ShouldStart()
	q.AddWorkers(ctx, &Worker{
		es:     es,
		db:     db,
		config: config,
		now:    time.Now,
	})
}

// Start schedules the periodic purge job.
// It must be called after the queue is started.
func Start(ctx context.Context, q *queue.Queue, config *Config) error {
	if config == nil || !config.Enabled {
		return nil
	}
	schedule, err := cron.ParseStandard(config.Interval)
	if err != nil {
		return zerrors.ThrowInvalidArgument(err, "PURGE-q2Lm9c", "invalid instance purge interval")
	}
	q.AddPeriodicJob(
		ctx,
		schedule,
		&PurgeJob{},
		queue.WithQueueName(QueueName),
		queue.WithMaxAttempts(config.MaxAttempts),
	)
	return nil
}
