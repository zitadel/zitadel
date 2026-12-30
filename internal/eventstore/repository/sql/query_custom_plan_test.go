package sql

import (
	"context"
	"database/sql"
	"testing"

	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/database"
	"github.com/zitadel/zitadel/internal/eventstore"
)

// Test_query_force_custom_plan_postgres checks against a real database that a query with
// [eventstore.SearchQueryBuilder.ForceCustomPlan] never uses a named prepared statement,
// as these are the only statements postgres creates generic plans for,
// and that it returns the same events as the query without it.
func Test_query_force_custom_plan_postgres(t *testing.T) {
	ctx := t.Context()
	instanceID := "custom-plan-" + t.Name()
	client := &Postgres{DB: &database.DB{DB: testClient, Database: new(testDB)}}

	t.Cleanup(func() {
		_, err := testClient.ExecContext(context.Background(), "DELETE FROM eventstore.events2 WHERE instance_id = $1", instanceID)
		assert.NoError(t, err)
	})
	for i, eventType := range []eventstore.EventType{
		"user.human.added",
		"user.human.password.check.succeeded",
		"user.human.password.changed",
		"user.human.password.check.succeeded",
		"user.human.password.check.failed",
	} {
		_, err := testClient.ExecContext(ctx,
			`INSERT INTO eventstore.events2 (instance_id, aggregate_type, aggregate_id, event_type, "sequence", revision, created_at, payload, creator, "owner", "position", in_tx_order)
			VALUES ($1, 'user', 'user1', $2, $3, 1, now(), NULL, 'creator', 'owner', $4, 1)`,
			instanceID, eventType, i+1, decimal.NewFromInt(int64(i+1)),
		)
		require.NoError(t, err)
	}

	for _, tt := range []struct {
		name            string
		forceCustomPlan bool
	}{
		{name: "default, prepared statement", forceCustomPlan: false},
		{name: "force custom plan, no prepared statement", forceCustomPlan: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			// prepared statements belong to a connection, the transaction pins it
			tx, err := testClient.BeginTx(ctx, nil)
			require.NoError(t, err)
			defer func() { assert.NoError(t, tx.Rollback()) }()
			// the connection might have been used by other tests
			before := countPreparedEventQueries(ctx, t, tx)

			// postgres decides between generic and custom plans from the 6th execution on
			for range 7 {
				builder := eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
					InstanceID(instanceID).
					SetTx(tx).
					AddQuery().AggregateTypes("user").AggregateIDs("user1").EventTypes("user.human.added", "user.human.password.changed").Builder().
					AddQuery().AggregateTypes("user").AggregateIDs("user1").EventTypes("user.human.password.check.succeeded", "user.human.password.check.failed").SequenceGreater(4).Builder()
				if tt.forceCustomPlan {
					builder = builder.ForceCustomPlan()
				}
				var sequences []uint64
				err = query(ctx, client, builder, eventstore.Reducer(func(event eventstore.Event) error {
					sequences = append(sequences, event.Sequence())
					return nil
				}), false)
				require.NoError(t, err)
				assert.Equal(t, []uint64{1, 3, 5}, sequences)
			}

			executions := countPreparedEventQueries(ctx, t, tx) - before
			if tt.forceCustomPlan {
				assert.Zero(t, executions, "the query must not be executed as a prepared statement")
				return
			}
			assert.Equal(t, 7, executions, "the query is expected to be executed as a prepared statement")
		})
	}
}

// countPreparedEventQueries returns how often the connection executed prepared statements reading events.
func countPreparedEventQueries(ctx context.Context, t *testing.T, tx *sql.Tx) (executions int) {
	t.Helper()
	err := tx.QueryRowContext(ctx,
		`SELECT COALESCE(SUM(generic_plans + custom_plans), 0) FROM pg_prepared_statements WHERE statement LIKE 'SELECT created_at, event_type%'`,
	).Scan(&executions)
	require.NoError(t, err)
	return executions
}
