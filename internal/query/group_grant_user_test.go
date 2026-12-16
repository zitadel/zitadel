package query

import (
	"context"
	"database/sql"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/database/postgres"
)

func TestUserHasGroupGrantForProjectQuery(t *testing.T) {
	stmt, args, err := userHasGroupGrantForProjectQuery("instance", "project", "user").ToSql()
	require.NoError(t, err)
	require.Equal(t, "SELECT EXISTS ( SELECT 1 FROM projections.group_grants1 AS gg"+
		" JOIN projections.group_users1 AS gu ON gu.instance_id = gg.instance_id AND gu.group_id = gg.group_id"+
		" WHERE gg.instance_id = $1 AND gg.project_id = $2 AND gu.user_id = $3 )", stmt)
	require.Equal(t, []interface{}{"instance", "project", "user"}, args)
}

func TestUserHasGroupGrantForProjectQuery_database(t *testing.T) {
	config, stop := postgres.StartEmbedded()
	defer stop()
	db, err := sql.Open("pgx", config.GetConnectionURL())
	require.NoError(t, err)
	defer db.Close()
	ctx := context.Background()
	_, err = db.ExecContext(ctx, `CREATE SCHEMA projections;
		CREATE TABLE projections.group_grants1 (id TEXT, instance_id TEXT, group_id TEXT, project_id TEXT);
		CREATE TABLE projections.group_users1 (group_id TEXT, user_id TEXT, instance_id TEXT)`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO projections.group_grants1 VALUES
		('grant', 'instance', 'granted-group', 'project'),
		('other-project', 'instance', 'other-group', 'other-project'),
		('other-instance', 'other', 'foreign-group', 'project')`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO projections.group_users1 VALUES
		('granted-group', 'member', 'instance'),
		('other-group', 'member-of-other-project', 'instance'),
		('foreign-group', 'member-of-other-instance', 'instance'),
		('foreign-group', 'member-of-other-instance', 'other'),
		('granted-group', 'member-in-other-instance', 'other')`)
	require.NoError(t, err)

	for _, tt := range []struct {
		userID string
		want   bool
	}{
		{userID: "member", want: true},
		{userID: "member-of-other-project"},
		// the group of another instance has a grant of the project, but the instance must match
		{userID: "member-of-other-instance"},
		{userID: "member-in-other-instance"},
		{userID: "no-member"},
	} {
		t.Run(tt.userID, func(t *testing.T) {
			stmt, args, err := userHasGroupGrantForProjectQuery("instance", "project", tt.userID).ToSql()
			require.NoError(t, err)
			var exists bool
			require.NoError(t, db.QueryRowContext(ctx, stmt, args...).Scan(&exists))
			require.Equal(t, tt.want, exists)
		})
	}
}
