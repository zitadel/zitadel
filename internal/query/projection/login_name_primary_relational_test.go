package projection

import (
	"database/sql"
	"slices"
	"testing"

	"github.com/brianvoe/gofakeit/v6"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/eventstore/handler/v2"
	"github.com/zitadel/zitadel/internal/repository/org"
	"github.com/zitadel/zitadel/internal/repository/user"
)

// TestLoginNameProjection_primaryLoginName checks which users have a primary row in the
// login_names3 view. Queries that list users (e.g. user grants) only return users with
// a primary login name, so a user must not have one while the org must use domains but
// none of its domains is primary yet: a verified domain is added as non-primary and the
// primary domain is set by a separate event.
func TestLoginNameProjection_primaryLoginName(t *testing.T) {
	rawTx, _ := getTransactions(t)
	t.Cleanup(func() {
		require.NoError(t, rawTx.Rollback())
	})
	createLoginNameTables(t, rawTx)

	instanceID := gofakeit.UUID()
	orgID := gofakeit.UUID()
	userID := gofakeit.UUID()

	orgAggregate := &org.NewAggregate(orgID).Aggregate
	orgAggregate.InstanceID = instanceID
	userAggregate := &user.NewAggregate(userID, orgID).Aggregate
	userAggregate.InstanceID = instanceID

	reduceLoginName(t, rawTx, org.NewDomainPolicyAddedEvent(t.Context(), orgAggregate, true, false, false))
	reduceLoginName(t, rawTx, user.NewMachineAddedEvent(t.Context(), userAggregate, "machine", "machine", "", false, domain.OIDCTokenTypeBearer))

	t.Run("org without domains falls back to a primary login name", func(t *testing.T) {
		// the domain is missing from the login name, but the row is primary
		assert.Equal(t, []loginNameRow{{"machine@", true}}, loginNamesOf(t, rawTx, instanceID, userID))
	})

	reduceLoginName(t, rawTx, org.NewDomainVerifiedEvent(t.Context(), orgAggregate, "a.example.com"))
	reduceLoginName(t, rawTx, org.NewDomainVerifiedEvent(t.Context(), orgAggregate, "b.example.com"))

	t.Run("org with only non-primary domains has no primary login name", func(t *testing.T) {
		assert.Equal(t, []loginNameRow{{"machine@a.example.com", false}, {"machine@b.example.com", false}}, loginNamesOf(t, rawTx, instanceID, userID))
		var userRows int
		require.NoError(t, rawTx.QueryRowContext(t.Context(),
			"SELECT COUNT(*) FROM "+LoginNameUserProjectionTable+" WHERE instance_id = $1 AND id = $2", instanceID, userID,
		).Scan(&userRows))
		assert.Equal(t, 1, userRows, "the user exists, so a check on "+LoginNameUserProjectionTable+" alone is not enough")
	})

	reduceLoginName(t, rawTx, org.NewDomainPrimarySetEvent(t.Context(), orgAggregate, "b.example.com"))

	t.Run("primary domain set", func(t *testing.T) {
		assert.Equal(t, []loginNameRow{{"machine@a.example.com", false}, {"machine@b.example.com", true}}, loginNamesOf(t, rawTx, instanceID, userID))
	})
}

type loginNameRow struct {
	LoginName string
	IsPrimary bool
}

func loginNamesOf(t *testing.T, tx *sql.Tx, instanceID, userID string) []loginNameRow {
	t.Helper()
	rows, err := tx.QueryContext(t.Context(),
		"SELECT login_name, is_primary FROM "+LoginNameProjectionTable+" WHERE instance_id = $1 AND user_id = $2 ORDER BY login_name",
		instanceID, userID,
	)
	require.NoError(t, err)
	defer rows.Close()
	var got []loginNameRow
	for rows.Next() {
		var row loginNameRow
		require.NoError(t, rows.Scan(&row.LoginName, &row.IsPrimary))
		got = append(got, row)
	}
	require.NoError(t, rows.Err())
	return got
}

func reduceLoginName(t *testing.T, tx *sql.Tx, event eventstore.Event) {
	t.Helper()
	reducers := new(loginNameProjection).Reducers()
	aggregateIdx := slices.IndexFunc(reducers, func(r handler.AggregateReducer) bool {
		return r.Aggregate == event.Aggregate().Type
	})
	require.Greater(t, aggregateIdx, -1)
	eventIdx := slices.IndexFunc(reducers[aggregateIdx].EventReducers, func(r handler.EventReducer) bool {
		return r.Event == event.Type()
	})
	require.Greater(t, eventIdx, -1)
	stmt, err := reducers[aggregateIdx].EventReducers[eventIdx].Reduce(event)
	require.NoError(t, err)
	require.NoError(t, stmt.Execute(t.Context(), tx, LoginNameProjectionTable))
}

// createLoginNameTables creates the tables of the login name projection with the
// columns the view uses, and the view itself.
func createLoginNameTables(t *testing.T, tx *sql.Tx) {
	t.Helper()
	for _, stmt := range []string{
		"CREATE SCHEMA IF NOT EXISTS projections",
		"CREATE TABLE " + LoginNameUserProjectionTable + " (id TEXT, user_name TEXT, user_name_lower TEXT GENERATED ALWAYS AS (lower(user_name)) STORED, resource_owner TEXT, instance_id TEXT, PRIMARY KEY (instance_id, id))",
		"CREATE TABLE " + LoginNameDomainProjectionTable + " (name TEXT, name_lower TEXT GENERATED ALWAYS AS (lower(name)) STORED, is_primary BOOLEAN DEFAULT false, resource_owner TEXT, instance_id TEXT, PRIMARY KEY (instance_id, resource_owner, name))",
		"CREATE TABLE " + LoginNamePolicyProjectionTable + " (must_be_domain BOOLEAN, is_default BOOLEAN, resource_owner TEXT, instance_id TEXT, PRIMARY KEY (instance_id, resource_owner))",
		"CREATE VIEW " + LoginNameProjectionTable + " AS " + loginNameViewStmt,
	} {
		_, err := tx.ExecContext(t.Context(), stmt)
		require.NoError(t, err, stmt)
	}
}
