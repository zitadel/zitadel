package handler

import (
	"context"
	"database/sql"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/database/postgres"
	"github.com/zitadel/zitadel/internal/eventstore/handler"
)

func startInitTestDB(t *testing.T) *sql.DB {
	t.Helper()
	config, cleanup := postgres.StartEmbedded()
	t.Cleanup(cleanup)

	db, err := sql.Open("pgx", config.GetConnectionURL())
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	_, err = db.Exec(`CREATE SCHEMA IF NOT EXISTS projections`)
	require.NoError(t, err)
	return db
}

// runInitCheck runs the check like [Handler.Init], with a lock timeout so a lock conflict fails instead of waiting.
func runInitCheck(t *testing.T, db *sql.DB, check *handler.Check, name string) error {
	t.Helper()
	ctx := context.Background()
	tx, err := db.BeginTx(ctx, nil)
	require.NoError(t, err)
	_, err = tx.Exec("SET LOCAL lock_timeout = '2s'")
	require.NoError(t, err)
	for _, execute := range check.Executes {
		next, err := execute(ctx, tx, name)
		if err != nil {
			_ = tx.Rollback()
			return err
		}
		if !next {
			break
		}
	}
	return tx.Commit()
}

// startWriter writes to the table in an open transaction, like a running projection while setup runs.
func startWriter(t *testing.T, db *sql.DB, stmts ...string) *sql.Tx {
	t.Helper()
	writer, err := db.BeginTx(context.Background(), nil)
	require.NoError(t, err)
	t.Cleanup(func() { _ = writer.Rollback() })
	for _, stmt := range stmts {
		_, err = writer.Exec(stmt)
		require.NoError(t, err)
	}
	return writer
}

func relationExists(t *testing.T, db *sql.DB, name string) bool {
	t.Helper()
	var exists bool
	require.NoError(t, db.QueryRow("SELECT to_regclass($1) IS NOT NULL", name).Scan(&exists))
	return exists
}

func TestNewViewCheck_existingViewTakesNoLocks(t *testing.T) {
	const view = "projections.init_test"
	check := func(extraIndices ...*Index) *handler.Check {
		usersOpts := []TableOption{WithIndex(NewIndex("name", []string{"instance_id", "name"}))}
		for _, index := range extraIndices {
			usersOpts = append(usersOpts, WithIndex(index))
		}
		return NewViewCheck(
			`SELECT u.instance_id, u.id, u.name, d.name AS domain FROM projections.init_test_users u LEFT JOIN projections.init_test_domains d ON u.instance_id = d.instance_id`,
			NewSuffixedTable(
				[]*InitColumn{
					NewColumn("instance_id", ColumnTypeText),
					NewColumn("id", ColumnTypeText),
					NewColumn("name", ColumnTypeText),
				},
				NewPrimaryKey("instance_id", "id"),
				"users",
				usersOpts...,
			),
			NewSuffixedTable(
				[]*InitColumn{
					NewColumn("instance_id", ColumnTypeText),
					NewColumn("name", ColumnTypeText),
				},
				NewPrimaryKey("instance_id", "name"),
				"domains",
				WithIndex(NewIndex("search", []string{"instance_id", "name"}, WithInclude("name"))),
			),
		)
	}
	db := startInitTestDB(t)

	require.NoError(t, runInitCheck(t, db, check(), view))
	require.True(t, relationExists(t, db, view))
	require.True(t, relationExists(t, db, "projections.init_test_users_name_idx"))
	require.True(t, relationExists(t, db, "projections.init_test_domains_search_idx"))

	startWriter(t, db,
		`INSERT INTO projections.init_test_domains (instance_id, name) VALUES ('instance', 'example.com')`,
		`INSERT INTO projections.init_test_users (instance_id, id, name) VALUES ('instance', 'user', 'name')`,
	)
	// an index missing under the name of the check, e.g. created by a setup step under another name,
	// must not lock the tables either
	require.NoError(t, runInitCheck(t, db, check(NewIndex("id", []string{"instance_id", "id"})), view))
}

func TestNewTableCheck_indices(t *testing.T) {
	const table = "projections.init_test_table"
	check := func(indices ...*Index) *handler.Check {
		opts := []TableOption{WithIndex(NewIndex("name", []string{"instance_id", "name"}))}
		for _, index := range indices {
			opts = append(opts, WithIndex(index))
		}
		return NewTableCheck(NewTable(
			[]*InitColumn{
				NewColumn("instance_id", ColumnTypeText),
				NewColumn("id", ColumnTypeText),
				NewColumn("name", ColumnTypeText),
			},
			NewPrimaryKey("instance_id", "id"),
			opts...,
		))
	}
	db := startInitTestDB(t)

	require.NoError(t, runInitCheck(t, db, check(), table))
	require.True(t, relationExists(t, db, "projections.init_test_table_name_idx"))

	t.Run("existing indices take no lock", func(t *testing.T) {
		writer := startWriter(t, db, `INSERT INTO projections.init_test_table (instance_id, id, name) VALUES ('instance', 'id', 'name')`)
		require.NoError(t, runInitCheck(t, db, check(), table))
		require.NoError(t, writer.Rollback())
	})

	t.Run("new index is created", func(t *testing.T) {
		require.NoError(t, runInitCheck(t, db, check(NewIndex("id", []string{"instance_id", "id"})), table))
		require.True(t, relationExists(t, db, "projections.init_test_table_id_idx"))
	})
}
