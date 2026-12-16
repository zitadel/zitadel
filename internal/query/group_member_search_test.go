package query

import (
	"context"
	"database/sql"
	"testing"

	sq "github.com/Masterminds/squirrel"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/database/postgres"
)

func TestGroupMemberSearchQuery(t *testing.T) {
	query, err := NewGroupMemberSearchQuery("user' OR true --")
	require.NoError(t, err)
	sql, args, err := query.toQuery(sq.Select("id").From("projections.groups1")).ToSql()
	require.NoError(t, err)
	require.Equal(t, "SELECT id FROM projections.groups1 WHERE projections.groups1.id IN ("+
		" SELECT projections.group_users1.group_id FROM projections.group_users1"+
		" WHERE projections.group_users1.instance_id = projections.groups1.instance_id"+
		" AND projections.group_users1.resource_owner = projections.groups1.resource_owner"+
		" AND projections.group_users1.user_id = ? )", sql)
	require.Equal(t, []interface{}{"user' OR true --"}, args)
}

func TestGroupMemberSearchQuery_database(t *testing.T) {
	config, stop := postgres.StartEmbedded()
	defer stop()
	db, err := sql.Open("pgx", config.GetConnectionURL())
	require.NoError(t, err)
	defer db.Close()
	ctx := context.Background()
	_, err = db.ExecContext(ctx, `CREATE SCHEMA projections;
		CREATE TABLE projections.groups1 (id TEXT, instance_id TEXT, resource_owner TEXT);
		CREATE TABLE projections.group_users1 (group_id TEXT, user_id TEXT, instance_id TEXT, resource_owner TEXT)`)
	require.NoError(t, err)
	for _, group := range []struct {
		id, instance, org string
	}{
		{"member", "instance", "org"},
		{"also-member", "instance", "org"},
		{"not-member", "instance", "org"},
		{"other-instance", "other", "org"},
		{"other-org", "instance", "other"},
	} {
		_, err = db.ExecContext(ctx, `INSERT INTO projections.groups1 VALUES ($1, $2, $3)`, group.id, group.instance, group.org)
		require.NoError(t, err)
	}
	for _, membership := range []struct {
		groupID, userID, instance, org string
	}{
		{"member", "user", "instance", "org"},
		{"also-member", "user", "instance", "org"},
		{"not-member", "other-user", "instance", "org"},
		// memberships with the same group ID in another instance or organization must not match
		{"not-member", "user", "other", "org"},
		{"not-member", "user", "instance", "other"},
		{"other-instance", "user", "other", "org"},
		{"other-org", "user", "instance", "other"},
	} {
		_, err = db.ExecContext(ctx, `INSERT INTO projections.group_users1 VALUES ($1, $2, $3, $4)`, membership.groupID, membership.userID, membership.instance, membership.org)
		require.NoError(t, err)
	}
	query, err := NewGroupMemberSearchQuery("user")
	require.NoError(t, err)
	statement, args, err := query.toQuery(sq.Select("id").From("projections.groups1").Where(sq.Eq{"instance_id": "instance", "resource_owner": "org"}).OrderBy("id")).PlaceholderFormat(sq.Dollar).ToSql()
	require.NoError(t, err)
	rows, err := db.QueryContext(ctx, statement, args...)
	require.NoError(t, err)
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		require.NoError(t, rows.Scan(&id))
		ids = append(ids, id)
	}
	require.NoError(t, rows.Err())
	require.Equal(t, []string{"also-member", "member"}, ids)
}
