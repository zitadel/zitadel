package query

import (
	"context"
	"database/sql"

	sq "github.com/Masterminds/squirrel"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/query/projection"
	"github.com/zitadel/zitadel/internal/telemetry/tracing"
	"github.com/zitadel/zitadel/internal/zerrors"
)

// UserHasGroupGrantForProject returns whether a group the user is a member of has a grant of the project.
// Like the project role check of the OIDC and SAML permission queries, it reads the projections directly:
// removed grants and memberships are deleted from them.
func (q *Queries) UserHasGroupGrantForProject(ctx context.Context, projectID, userID string) (exists bool, err error) {
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	stmt, args, err := userHasGroupGrantForProjectQuery(authz.GetInstance(ctx).InstanceID(), projectID, userID).ToSql()
	if err != nil {
		return false, zerrors.ThrowInternal(err, "QUERY-GGU1", "Errors.Query.SQLStatement")
	}
	err = q.client.QueryRowContext(ctx, func(row *sql.Row) error {
		return row.Scan(&exists)
	}, stmt, args...)
	if err != nil {
		return false, zerrors.ThrowInternal(err, "QUERY-GGU2", "Errors.Internal")
	}
	return exists, nil
}

func userHasGroupGrantForProjectQuery(instanceID, projectID, userID string) sq.SelectBuilder {
	return sq.Select("1").
		Prefix("SELECT EXISTS (").
		From(projection.GroupGrantProjectionTable + " AS gg").
		Join(projection.GroupUsersProjectionTable + " AS gu ON gu." + projection.GroupUsersColumnInstanceID + " = gg." + projection.GroupGrantInstanceID +
			" AND gu." + projection.GroupUsersColumnGroupID + " = gg." + projection.GroupGrantGroupID).
		Where(sq.Eq{
			"gg." + projection.GroupGrantInstanceID:   instanceID,
			"gg." + projection.GroupGrantProjectID:    projectID,
			"gu." + projection.GroupUsersColumnUserID: userID,
		}).
		Suffix(")").
		PlaceholderFormat(sq.Dollar)
}
