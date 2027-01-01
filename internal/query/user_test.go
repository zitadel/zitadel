package query

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	sq "github.com/Masterminds/squirrel"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/text/language"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/database"
	db_mock "github.com/zitadel/zitadel/internal/database/mock"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestUser_userCheckPermission(t *testing.T) {
	type args struct {
		ctxData       string
		resourceowner string
		user          string
	}
	type perm struct {
		resourceowner string
		user          string
	}
	tests := []struct {
		name        string
		wantErr     bool
		args        args
		permissions []perm
	}{
		{
			name: "permission, self",
			args: args{
				resourceowner: "org",
				user:          "user",
				ctxData:       "user",
			},
			permissions: []perm{},
		},
		{
			name: "permission, user",
			args: args{
				resourceowner: "org1",
				user:          "user1",
				ctxData:       "user2",
			},
			permissions: []perm{{"org1", "user1"}},
			wantErr:     false,
		},
		{
			name: "permission, org",
			args: args{
				resourceowner: "org1",
				user:          "user1",
				ctxData:       "user2",
			},
			permissions: []perm{{"org1", "user3"}},
		},
		{
			name: "permission, none",
			args: args{
				resourceowner: "org1",
				user:          "user1",
				ctxData:       "user2",
			},
			permissions: []perm{},
			wantErr:     true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			checkPermission := func(ctx context.Context, permission, orgID, resourceID string) (err error) {
				for _, perm := range tt.permissions {
					if resourceID == perm.user {
						return nil
					}
					if orgID == perm.resourceowner {
						return nil
					}
				}
				return errors.New("failed")
			}

			granted := userCheckPermission(authz.SetCtxData(context.Background(), authz.CtxData{UserID: tt.args.ctxData}), tt.args.resourceowner, tt.args.user, checkPermission)
			if tt.wantErr {
				assert.Error(t, granted)
			} else {
				assert.NoError(t, granted)
			}
		})
	}
}

var (
	profileQuery = `SELECT projections.users14.id,` +
		` projections.users14.creation_date,` +
		` projections.users14.change_date,` +
		` projections.users14.resource_owner,` +
		` projections.users14.sequence,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.first_name,` +
		` projections.users14_humans.last_name,` +
		` projections.users14_humans.nick_name,` +
		` projections.users14_humans.display_name,` +
		` projections.users14_humans.preferred_language,` +
		` projections.users14_humans.gender,` +
		` projections.users14_humans.avatar_key` +
		` FROM projections.users14` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id`
	profileCols = []string{
		"id",
		"creation_date",
		"change_date",
		"resource_owner",
		"sequence",
		"user_id",
		"first_name",
		"last_name",
		"nick_name",
		"display_name",
		"preferred_language",
		"gender",
		"avatar_key",
	}
	emailQuery = `SELECT projections.users14.id,` +
		` projections.users14.creation_date,` +
		` projections.users14.change_date,` +
		` projections.users14.resource_owner,` +
		` projections.users14.sequence,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.email,` +
		` projections.users14_humans.is_email_verified` +
		` FROM projections.users14` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id`
	emailCols = []string{
		"id",
		"creation_date",
		"change_date",
		"resource_owner",
		"sequence",
		"user_id",
		"email",
		"is_email_verified",
	}
	phoneQuery = `SELECT projections.users14.id,` +
		` projections.users14.creation_date,` +
		` projections.users14.change_date,` +
		` projections.users14.resource_owner,` +
		` projections.users14.sequence,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.phone,` +
		` projections.users14_humans.is_phone_verified` +
		` FROM projections.users14` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id`
	phoneCols = []string{
		"id",
		"creation_date",
		"change_date",
		"resource_owner",
		"sequence",
		"user_id",
		"phone",
		"is_phone_verified",
	}
	userUniqueQuery = `SELECT projections.users14.id,` +
		` projections.users14.state,` +
		` projections.users14.username,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.email,` +
		` projections.users14_humans.is_email_verified` +
		` FROM projections.users14` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id`
	userUniqueCols = []string{
		"id",
		"state",
		"username",
		"user_id",
		"email",
		"is_email_verified",
	}
	notifyUserQuery = `SELECT projections.users14.id,` +
		` projections.users14.creation_date,` +
		` projections.users14.change_date,` +
		` projections.users14.resource_owner,` +
		` projections.users14.sequence,` +
		` projections.users14.state,` +
		` projections.users14.type,` +
		` projections.users14.username,` +
		` login_names.login_names,` +
		` login_names.preferred_login_name,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.first_name,` +
		` projections.users14_humans.last_name,` +
		` projections.users14_humans.nick_name,` +
		` projections.users14_humans.display_name,` +
		` projections.users14_humans.preferred_language,` +
		` projections.users14_humans.gender,` +
		` projections.users14_humans.avatar_key,` +
		` projections.users14_notifications.user_id,` +
		` projections.users14_notifications.last_email,` +
		` projections.users14_notifications.verified_email,` +
		` projections.users14_notifications.last_phone,` +
		` projections.users14_notifications.verified_phone,` +
		` projections.users14_notifications.password_set,` +
		` COUNT(*) OVER ()` +
		` FROM projections.users14` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id` +
		` LEFT JOIN projections.users14_notifications ON projections.users14.id = projections.users14_notifications.user_id AND projections.users14.instance_id = projections.users14_notifications.instance_id` +
		` LEFT JOIN LATERAL (SELECT ARRAY_AGG(ln.login_name ORDER BY ln.login_name) AS login_names, MAX(CASE WHEN ln.is_primary THEN ln.login_name ELSE NULL END) AS preferred_login_name FROM projections.login_names3 AS ln WHERE ln.user_id = projections.users14.id AND ln.instance_id = projections.users14.instance_id) AS login_names ON TRUE`
	notifyUserCols = []string{
		"id",
		"creation_date",
		"change_date",
		"resource_owner",
		"sequence",
		"state",
		"type",
		"username",
		"login_names",
		"preferred_login_name",
		// User (human)
		"user_id",
		"first_name",
		"last_name",
		"nick_name",
		"display_name",
		"preferred_language",
		"gender",
		"avatar_key",
		// service account
		"user_id",
		"last_email",
		"verified_email",
		"last_phone",
		"verified_phone",
		"password_set",
		"count",
	}
	usersQuery = `SELECT projections.users14.id,` +
		` projections.users14.creation_date,` +
		` projections.users14.change_date,` +
		` projections.users14.resource_owner,` +
		` projections.users14.sequence,` +
		` projections.users14.state,` +
		` projections.users14.type,` +
		` projections.users14.username,` +
		` login_names.login_names,` +
		` login_names.preferred_login_name,` +
		` projections.users14_humans.user_id,` +
		` projections.users14_humans.first_name,` +
		` projections.users14_humans.last_name,` +
		` projections.users14_humans.nick_name,` +
		` projections.users14_humans.display_name,` +
		` projections.users14_humans.preferred_language,` +
		` projections.users14_humans.gender,` +
		` projections.users14_humans.avatar_key,` +
		` projections.users14_humans.email,` +
		` projections.users14_humans.is_email_verified,` +
		` projections.users14_humans.phone,` +
		` projections.users14_humans.is_phone_verified,` +
		` projections.users14_humans.password_change_required,` +
		` projections.users14_humans.password_changed,` +
		` projections.users14_humans.mfa_init_skipped,` +
		` projections.users14_machines.user_id,` +
		` projections.users14_machines.name,` +
		` projections.users14_machines.description,` +
		` projections.users14_machines.secret,` +
		` projections.users14_machines.access_token_type,` +
		` page.sort_col,` +
		` (SELECT COUNT(*) FROM projections.users14 WHERE projections.users14.instance_id = $1) AS total` +
		` FROM (SELECT projections.users14.id, projections.users14.id AS sort_col FROM projections.users14 WHERE projections.users14.instance_id = $2 ORDER BY sort_col DESC) AS page` +
		` JOIN projections.users14 ON projections.users14.id = page.id AND projections.users14.instance_id = $3` +
		` LEFT JOIN projections.users14_humans ON projections.users14.id = projections.users14_humans.user_id AND projections.users14.instance_id = projections.users14_humans.instance_id` +
		` LEFT JOIN projections.users14_machines ON projections.users14.id = projections.users14_machines.user_id AND projections.users14.instance_id = projections.users14_machines.instance_id` +
		` LEFT JOIN LATERAL (SELECT ARRAY_AGG(ln.login_name ORDER BY ln.login_name) AS login_names, MAX(CASE WHEN ln.is_primary THEN ln.login_name ELSE NULL END) AS preferred_login_name FROM projections.login_names3 AS ln WHERE ln.user_id = projections.users14.id AND ln.instance_id = projections.users14.instance_id) AS login_names ON TRUE` +
		` ORDER BY page.sort_col DESC`
	usersQueryWithLimitOffset = strings.Replace(usersQuery,
		`ORDER BY sort_col DESC) AS page`,
		`ORDER BY sort_col DESC LIMIT 2 OFFSET 1) AS page`,
		1,
	)
	usersCols = []string{
		"id",
		"creation_date",
		"change_date",
		"resource_owner",
		"sequence",
		"state",
		"type",
		"username",
		"login_names",
		"preferred_login_name",
		// User (human)
		"user_id",
		"first_name",
		"last_name",
		"nick_name",
		"display_name",
		"preferred_language",
		"gender",
		"avatar_key",
		"email",
		"is_email_verified",
		"phone",
		"is_phone_verified",
		"password_change_required",
		"password_changed",
		"mfa_init_skipped",
		// service account
		"user_id",
		"name",
		"description",
		"secret",
		"access_token_type",
		"sort_col",
		"count",
	}
	countUsersQuery = "SELECT COUNT(*) FROM projections.users14 WHERE projections.users14.instance_id = $1"
	countUsersCols  = []string{"count"}
)

func Test_UserPrepares(t *testing.T) {
	type want struct {
		sqlExpectations sqlExpectation
		err             checkErr
	}
	tests := []struct {
		name    string
		prepare interface{}
		want    want
		object  interface{}
	}{
		{
			name:    "prepareProfileQuery no result",
			prepare: prepareProfileQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(profileQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Profile)(nil),
		},
		{
			name:    "prepareProfileQuery human found",
			prepare: prepareProfileQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(profileQuery),
					profileCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						"id",
						"first_name",
						"last_name",
						"nick_name",
						"display_name",
						"de",
						domain.GenderUnspecified,
						"avatar_key",
					},
				),
			},
			object: &Profile{
				ID:                "id",
				CreationDate:      testNow,
				ChangeDate:        testNow,
				ResourceOwner:     "resource_owner",
				Sequence:          20211108,
				FirstName:         "first_name",
				LastName:          "last_name",
				NickName:          "nick_name",
				DisplayName:       "display_name",
				AvatarKey:         "avatar_key",
				PreferredLanguage: language.German,
				Gender:            domain.GenderUnspecified,
			},
		},
		{
			name:    "prepareProfileQuery not human found (error)",
			prepare: prepareProfileQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(profileQuery),
					profileCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						nil,
						nil,
						nil,
						nil,
						nil,
						nil,
						nil,
						nil,
					},
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsPreconditionFailed(err) {
						return fmt.Errorf("err should be zitadel.PredconditionError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Profile)(nil),
		},
		{
			name:    "prepareProfileQuery sql err",
			prepare: prepareProfileQuery,
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(profileQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Profile)(nil),
		},
		{
			name:    "prepareEmailQuery no result",
			prepare: prepareEmailQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(emailQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Email)(nil),
		},
		{
			name:    "prepareEmailQuery human found",
			prepare: prepareEmailQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(emailQuery),
					emailCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						//domain.UserStateActive,
						"id",
						"email",
						true,
					},
				),
			},
			object: &Email{
				ID:            "id",
				CreationDate:  testNow,
				ChangeDate:    testNow,
				ResourceOwner: "resource_owner",
				Sequence:      20211108,
				//State:              domain.UserStateActive,
				Email:      "email",
				IsVerified: true,
			},
		},
		{
			name:    "prepareEmailQuery not human found (error)",
			prepare: prepareEmailQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(emailQuery),
					emailCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						//domain.UserStateActive,
						nil,
						nil,
						nil,
					},
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsPreconditionFailed(err) {
						return fmt.Errorf("err should be zitadel.PredconditionError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Email)(nil),
		},
		{
			name:    "prepareEmailQuery sql err",
			prepare: prepareEmailQuery,
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(emailQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Email)(nil),
		},
		{
			name:    "preparePhoneQuery no result",
			prepare: preparePhoneQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(phoneQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Phone)(nil),
		},
		{
			name:    "preparePhoneQuery human found",
			prepare: preparePhoneQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(phoneQuery),
					phoneCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						//domain.UserStateActive,
						"id",
						"phone",
						true,
					},
				),
			},
			object: &Phone{
				ID:            "id",
				CreationDate:  testNow,
				ChangeDate:    testNow,
				ResourceOwner: "resource_owner",
				Sequence:      20211108,
				//State:              domain.UserStateActive,
				Phone:      "phone",
				IsVerified: true,
			},
		},
		{
			name:    "preparePhoneQuery not human found (error)",
			prepare: preparePhoneQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(phoneQuery),
					phoneCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						//domain.UserStateActive,
						nil,
						nil,
						nil,
					},
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsPreconditionFailed(err) {
						return fmt.Errorf("err should be zitadel.PredconditionError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Phone)(nil),
		},
		{
			name:    "preparePhoneQuery sql err",
			prepare: preparePhoneQuery,
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(phoneQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Phone)(nil),
		},
		{
			name:    "prepareUserUniqueQuery no result",
			prepare: prepareUserUniqueQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(userUniqueQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: true,
		},
		{
			name:    "prepareUserUniqueQuery found",
			prepare: prepareUserUniqueQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(userUniqueQuery),
					userUniqueCols,
					[]driver.Value{
						"id",
						domain.UserStateActive,
						"username",
						"id",
						"email",
						true,
					},
				),
			},
			object: false,
		},
		{
			name:    "prepareUserUniqueQuery sql err",
			prepare: prepareUserUniqueQuery,
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(userUniqueQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: false,
		},
		{
			name:    "prepareNotifyUserQuery no result",
			prepare: prepareNotifyUserQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(notifyUserQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*NotifyUser)(nil),
		},
		{
			name:    "prepareNotifyUserQuery notify found",
			prepare: prepareNotifyUserQuery,
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(notifyUserQuery),
					notifyUserCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						domain.UserStateActive,
						domain.UserTypeHuman,
						"username",
						database.TextArray[string]{"login_name1", "login_name2"},
						"login_name1",
						// User (human)
						"id",
						"first_name",
						"last_name",
						"nick_name",
						"display_name",
						"de",
						domain.GenderUnspecified,
						"avatar_key",
						//notify
						"id",
						"lastEmail",
						"verifiedEmail",
						"lastPhone",
						"verifiedPhone",
						true,
						1,
					},
				),
			},
			object: &NotifyUser{
				ID:                 "id",
				CreationDate:       testNow,
				ChangeDate:         testNow,
				ResourceOwner:      "resource_owner",
				Sequence:           20211108,
				State:              domain.UserStateActive,
				Type:               domain.UserTypeHuman,
				Username:           "username",
				LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
				PreferredLoginName: "login_name1",
				FirstName:          "first_name",
				LastName:           "last_name",
				NickName:           "nick_name",
				DisplayName:        "display_name",
				AvatarKey:          "avatar_key",
				PreferredLanguage:  language.German,
				Gender:             domain.GenderUnspecified,
				LastEmail:          "lastEmail",
				VerifiedEmail:      "verifiedEmail",
				LastPhone:          "lastPhone",
				VerifiedPhone:      "verifiedPhone",
				PasswordSet:        true,
			},
		},
		{
			name:    "prepareNotifyUserQuery not notify found (error)",
			prepare: prepareNotifyUserQuery,
			want: want{
				sqlExpectations: mockQueryScanErr(
					regexp.QuoteMeta(notifyUserQuery),
					notifyUserCols,
					[]driver.Value{
						"id",
						testNow,
						testNow,
						"resource_owner",
						uint64(20211108),
						domain.UserStateActive,
						domain.UserTypeHuman,
						"username",
						database.TextArray[string]{"login_name1", "login_name2"},
						"login_name1",
						// User (human)
						"id",
						"first_name",
						"last_name",
						"nick_name",
						"display_name",
						"de",
						domain.GenderUnspecified,
						"avatar_key",
						nil,
						nil,
						nil,
						nil,
						nil,
						nil,
						1,
					},
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsPreconditionFailed(err) {
						return fmt.Errorf("err should be zitadel.PredconditionError got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*NotifyUser)(nil),
		},
		{
			name:    "prepareNotifyUserQuery sql err",
			prepare: prepareNotifyUserQuery,
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(notifyUserQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*NotifyUser)(nil),
		},
		{
			name: "prepareUsersQuery no result",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (*Users, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(usersQuery),
					nil,
					nil,
				),
				err: func(err error) (error, bool) {
					if !zerrors.IsNotFound(err) {
						return fmt.Errorf("err should be zitadel.NotFoundError got: %w", err), false
					}
					return nil, true
				},
			},
			object: &Users{Users: []*User{}},
		},
		{
			name: "prepareUsersQuery one result",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (*Users, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueries(
					regexp.QuoteMeta(usersQuery),
					usersCols,
					[][]driver.Value{
						{
							"id",
							testNow,
							testNow,
							"resource_owner",
							uint64(20211108),
							domain.UserStateActive,
							domain.UserTypeHuman,
							"username",
							database.TextArray[string]{"login_name1", "login_name2"},
							"login_name1",
							// User (human)
							"id",
							"first_name",
							"last_name",
							"nick_name",
							"display_name",
							"de",
							domain.GenderUnspecified,
							"avatar_key",
							"email",
							true,
							"phone",
							true,
							true,
							testNow,
							testNow,
							// service account
							nil,
							nil,
							nil,
							nil,
							nil,
							"id", // orderBy col
						},
					},
				),
			},
			object: &Users{
				SearchResponse: SearchResponse{Count: 1},
				Users: []*User{
					{
						ID:                 "id",
						CreationDate:       testNow,
						ChangeDate:         testNow,
						ResourceOwner:      "resource_owner",
						Sequence:           20211108,
						State:              domain.UserStateActive,
						Type:               domain.UserTypeHuman,
						Username:           "username",
						LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
						PreferredLoginName: "login_name1",
						Human: &Human{
							FirstName:              "first_name",
							LastName:               "last_name",
							NickName:               "nick_name",
							DisplayName:            "display_name",
							AvatarKey:              "avatar_key",
							PreferredLanguage:      language.German,
							Gender:                 domain.GenderUnspecified,
							Email:                  "email",
							IsEmailVerified:        true,
							Phone:                  "phone",
							IsPhoneVerified:        true,
							PasswordChangeRequired: true,
							PasswordChanged:        testNow,
							MFAInitSkipped:         testNow,
						},
					},
				},
			},
		},
		{
			name: "prepareUsersQuery one result, no sorting",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (*Users, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueries(
					regexp.QuoteMeta(usersQuery),
					usersCols,
					[][]driver.Value{
						{
							"id",
							testNow,
							testNow,
							"resource_owner",
							uint64(20211108),
							domain.UserStateActive,
							domain.UserTypeHuman,
							"username",
							database.TextArray[string]{"login_name1", "login_name2"},
							"login_name1",
							// User (human)
							"id",
							"first_name",
							"last_name",
							"nick_name",
							"display_name",
							"de",
							domain.GenderUnspecified,
							"avatar_key",
							"email",
							true,
							"phone",
							true,
							true,
							testNow,
							testNow,
							// service account
							nil,
							nil,
							nil,
							nil,
							nil,
							"id", // orderBy col
						},
					},
				),
			},
			object: &Users{
				SearchResponse: SearchResponse{Count: 1},
				Users: []*User{
					{
						ID:                 "id",
						CreationDate:       testNow,
						ChangeDate:         testNow,
						ResourceOwner:      "resource_owner",
						Sequence:           20211108,
						State:              domain.UserStateActive,
						Type:               domain.UserTypeHuman,
						Username:           "username",
						LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
						PreferredLoginName: "login_name1",
						Human: &Human{
							FirstName:              "first_name",
							LastName:               "last_name",
							NickName:               "nick_name",
							DisplayName:            "display_name",
							AvatarKey:              "avatar_key",
							PreferredLanguage:      language.German,
							Gender:                 domain.GenderUnspecified,
							Email:                  "email",
							IsEmailVerified:        true,
							Phone:                  "phone",
							IsPhoneVerified:        true,
							PasswordChangeRequired: true,
							PasswordChanged:        testNow,
							MFAInitSkipped:         testNow,
						},
					},
				},
			},
		},
		{
			name: "prepareUsersQuery multiple results, offset and limit",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (*Users, error)) {
				q := &UserSearchQueries{
					SearchRequest: SearchRequest{
						Offset: 1,
						Limit:  2,
					},
				}
				return q.prepareUsersQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueries(
					regexp.QuoteMeta(usersQueryWithLimitOffset),
					usersCols,
					[][]driver.Value{
						{
							"id",
							testNow,
							testNow,
							"resource_owner",
							uint64(20211108),
							domain.UserStateActive,
							domain.UserTypeHuman,
							"username",
							database.TextArray[string]{"login_name1", "login_name2"},
							"login_name1",
							// User (human)
							"id",
							"first_name",
							"last_name",
							"nick_name",
							"display_name",
							"de",
							domain.GenderUnspecified,
							"avatar_key",
							"email",
							true,
							"phone",
							true,
							true,
							testNow,
							testNow,
							// service account
							nil,
							nil,
							nil,
							nil,
							nil,
							"id", // orderBy col
						},
						{
							"id",
							testNow,
							testNow,
							"resource_owner",
							uint64(20211108),
							domain.UserStateActive,
							domain.UserTypeMachine,
							"username",
							database.TextArray[string]{"login_name1", "login_name2"},
							"login_name1",
							// User (human)
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							nil,
							// service account
							"id",
							"name",
							"description",
							"secret",
							domain.OIDCTokenTypeBearer,
							"id", // orderBy col
						},
					},
				),
			},
			object: &Users{
				SearchResponse: SearchResponse{Count: 2},
				Users: []*User{
					{
						ID:                 "id",
						CreationDate:       testNow,
						ChangeDate:         testNow,
						ResourceOwner:      "resource_owner",
						Sequence:           20211108,
						State:              domain.UserStateActive,
						Type:               domain.UserTypeHuman,
						Username:           "username",
						LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
						PreferredLoginName: "login_name1",
						Human: &Human{
							FirstName:              "first_name",
							LastName:               "last_name",
							NickName:               "nick_name",
							DisplayName:            "display_name",
							AvatarKey:              "avatar_key",
							PreferredLanguage:      language.German,
							Gender:                 domain.GenderUnspecified,
							Email:                  "email",
							IsEmailVerified:        true,
							Phone:                  "phone",
							IsPhoneVerified:        true,
							PasswordChangeRequired: true,
							PasswordChanged:        testNow,
							MFAInitSkipped:         testNow,
						},
					},
					{
						ID:                 "id",
						CreationDate:       testNow,
						ChangeDate:         testNow,
						ResourceOwner:      "resource_owner",
						Sequence:           20211108,
						State:              domain.UserStateActive,
						Type:               domain.UserTypeMachine,
						Username:           "username",
						LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
						PreferredLoginName: "login_name1",
						Machine: &Machine{
							Name:            "name",
							Description:     "description",
							EncodedSecret:   "secret",
							AccessTokenType: domain.OIDCTokenTypeBearer,
						},
					},
				},
			},
		},
		{
			name: "prepareUsersQuery sql err",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (*Users, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(usersQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
			object: (*Users)(nil),
		},
		{
			name: "prepareCountUsersQuery no result",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (uint64, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersCountQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQuery(
					regexp.QuoteMeta(countUsersQuery),
					nil,
					nil,
				),
			},
			object: uint64(0),
		},
		{
			name: "prepareCountUsersQuery one result",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (uint64, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersCountQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueries(
					regexp.QuoteMeta(countUsersQuery),
					countUsersCols,
					[][]driver.Value{{uint64(1)}},
				),
			},
			object: uint64(1),
		},
		{
			name: "prepareCountUsersQuery multiple results",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (uint64, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersCountQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueries(
					regexp.QuoteMeta(countUsersQuery),
					countUsersCols,
					[][]driver.Value{{uint64(2)}},
				),
			},
			object: uint64(2),
		},
		{
			name: "prepareCountUsersQuery sql err",
			prepare: func() (sq.SelectBuilder, func(*sql.Rows) (uint64, error)) {
				q := &UserSearchQueries{}
				return q.prepareUsersCountQuery(t.Context(), false)
			},
			want: want{
				sqlExpectations: mockQueryErr(
					regexp.QuoteMeta(countUsersQuery),
					sql.ErrConnDone,
				),
				err: func(err error) (error, bool) {
					if !errors.Is(err, sql.ErrConnDone) {
						return fmt.Errorf("err should be sql.ErrConnDone got: %w", err), false
					}
					return nil, true
				},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assertPrepare(t, tt.prepare, tt.object, tt.want.sqlExpectations, tt.want.err)
		})
	}
}

func TestQueries_IsUserAdmin(t *testing.T) {
	const (
		instanceID = "instance-id"
		userID     = "user-id"
	)

	// The projection handlers are nil until projection.Create has run,
	// so the trigger is always stubbed here.
	triggerErr := errors.New("trigger failed")

	tests := []struct {
		name       string
		triggerErr error
		expect     sqlExpectation
		want       bool
		wantErr    error
	}{
		{
			name:       "trigger error",
			triggerErr: triggerErr,
			wantErr:    zerrors.ThrowInternal(triggerErr, "QUERY-UTh3k", "Errors.Internal"),
		},
		{
			name:    "query error",
			expect:  mockQueryErr(userIsAdminQuery, sql.ErrConnDone, instanceID, userID),
			wantErr: zerrors.ThrowInternal(sql.ErrConnDone, "QUERY-Ao1re", "Errors.Internal"),
		},
		{
			name: "no rows (user not admin)",
			expect: mockQuery(
				userIsAdminQuery,
				[]string{"f1"},
				nil,
				instanceID,
				userID,
			),
			want:    false,
			wantErr: nil,
		},
		{
			name: "admin user",
			expect: mockQuery(
				userIsAdminQuery,
				[]string{"f1"},
				[]driver.Value{true},
				instanceID,
				userID,
			),
			want:    true,
			wantErr: nil,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client, mock, err := sqlmock.New(
				sqlmock.QueryMatcherOption(sqlmock.QueryMatcherEqual),
			)
			require.NoError(t, err, "mock client setup")
			defer client.Close()
			// A test case without expectation must not reach the database.
			if tt.expect != nil {
				mock = tt.expect(mock)
			}

			var triggered bool
			q := &Queries{
				client: &database.DB{DB: client},
				triggerMemberProjections: func(ctx context.Context) (context.Context, error) {
					triggered = true
					return ctx, tt.triggerErr
				},
			}

			ctx := authz.WithInstanceID(t.Context(), instanceID)
			got, err := q.IsUserAdmin(ctx, userID)
			require.ErrorIs(t, err, tt.wantErr)
			assert.Equal(t, tt.want, got)
			assert.True(t, triggered, "member projections must be triggered")

			err = mock.ExpectationsWereMet()
			assert.NoError(t, err)
		})
	}
}

func TestQueries_SearchClaimedUserIDsOfOrgDomain(t *testing.T) {
	const (
		instanceID = "instance-id"
		orgID      = "org-id"
	)
	tests := []struct {
		name    string
		domain  string
		expect  sqlExpectation
		want    []string
		wantErr error
	}{
		{
			name:   "empty domain, no query",
			domain: "  ",
		},
		{
			name:   "domain is trimmed, case is unchanged",
			domain: " Example.COM ",
			expect: mockQueries(
				userClaimedUserIDOfOrgDomain,
				[]string{"id"},
				[][]driver.Value{{"user1"}, {"user2"}},
				instanceID,
				"Example.COM",
				orgID,
			),
			want: []string{"user1", "user2"},
		},
		{
			name:   "LIKE metacharacters are passed unchanged",
			domain: "%.test",
			expect: mockQueries(
				userClaimedUserIDOfOrgDomain,
				[]string{"id"},
				nil,
				instanceID,
				"%.test",
				orgID,
			),
			want: []string{},
		},
		{
			name:    "query error",
			domain:  "example.com",
			expect:  mockQueryErr(userClaimedUserIDOfOrgDomain, sql.ErrConnDone, instanceID, "example.com", orgID),
			wantErr: sql.ErrConnDone,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client, mock, err := sqlmock.New(
				sqlmock.QueryMatcherOption(sqlmock.QueryMatcherEqual),
			)
			require.NoError(t, err, "mock client setup")
			defer client.Close()
			// A test case without expectation must not reach the database.
			if tt.expect != nil {
				mock = tt.expect(mock)
			}
			q := &Queries{
				client: &database.DB{DB: client},
			}

			ctx := authz.WithInstanceID(t.Context(), instanceID)
			got, err := q.SearchClaimedUserIDsOfOrgDomain(ctx, tt.domain, orgID)
			require.ErrorIs(t, err, tt.wantErr)
			assert.Equal(t, tt.want, got)
			assert.NoError(t, mock.ExpectationsWereMet())
		})
	}
}

func TestQueries_SearchUsers(t *testing.T) {
	const instanceID = "inst-1"
	ctx := authz.WithInstanceID(t.Context(), instanceID)
	permCtx := authz.SetCtxData(ctx, authz.CtxData{UserID: "caller"})

	loginNameQuery, err := NewUserLoginNameExistsQuery("user@org.localhost", TextEqualsIgnoreCase)
	require.NoError(t, err)
	loginNameContainsQuery, err := NewUserLoginNameExistsQuery("user", TextContainsIgnoreCase)
	require.NoError(t, err)
	orgQuery, err := NewUserResourceOwnerSearchQuery("org1", TextEquals)
	require.NoError(t, err)

	type args struct {
		ctx               context.Context
		queries           *UserSearchQueries
		permissionCheckV2 bool
	}
	tests := []struct {
		name      string
		args      args
		pageRows  [][]driver.Value
		wantCount uint64
		wantUsers []*User
	}{
		{
			name: "count applied from scalar subquery",
			args: args{
				ctx: ctx,
				queries: &UserSearchQueries{
					SearchRequest: SearchRequest{Limit: 20},
				},
			},
			pageRows:  [][]driver.Value{humanUsersQueryRow(42)},
			wantCount: 42,
			wantUsers: []*User{expectedHumanUser()},
		},
		{
			name: "empty page has zero count",
			args: args{
				ctx: ctx,
				queries: &UserSearchQueries{
					SearchRequest: SearchRequest{Limit: 20, Offset: 17500},
				},
			},
			wantCount: 0,
			wantUsers: []*User{},
		},
		{
			name: "permission clause on page subquery",
			args: args{
				ctx: permCtx,
				queries: &UserSearchQueries{
					SearchRequest: SearchRequest{Limit: 20},
					Queries:       []SearchQuery{orgQuery},
				},
				permissionCheckV2: true,
			},
			pageRows:  [][]driver.Value{humanUsersQueryRow(3)},
			wantCount: 3,
			wantUsers: []*User{expectedHumanUser()},
		},
		{
			name: "login-name seek on inner page",
			args: args{
				ctx: ctx,
				queries: &UserSearchQueries{
					SearchRequest: SearchRequest{Limit: 20},
					Queries:       []SearchQuery{loginNameQuery},
				},
			},
			pageRows:  [][]driver.Value{humanUsersQueryRow(1)},
			wantCount: 1,
			wantUsers: []*User{expectedHumanUser()},
		},
		{
			name: "login-name pattern matched once per statement",
			args: args{
				ctx: ctx,
				queries: &UserSearchQueries{
					SearchRequest: SearchRequest{Limit: 20},
					Queries:       []SearchQuery{loginNameContainsQuery, orgQuery},
				},
			},
			pageRows:  [][]driver.Value{humanUsersQueryRow(1)},
			wantCount: 1,
			wantUsers: []*User{expectedHumanUser()},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pageStmt, pageArgs := mustUsersPageSQL(t, tt.args.ctx, cloneUserSearchQueries(tt.args.queries), tt.args.permissionCheckV2)
			latestStmt, latestArgs := mustLatestUserStateSQL(t, instanceID)
			inner, outer := splitUsersPageSQL(t, pageStmt)

			assert.NotContains(t, pageStmt, "COUNT(*) OVER ()")
			assert.Contains(t, pageStmt, "(SELECT COUNT(*)")
			assert.NotContains(t, inner, "SELECT COUNT(*)")
			assert.NotContains(t, outer, "SELECT COUNT(*)")
			if tt.args.permissionCheckV2 {
				assert.Contains(t, inner, "eventstore.permitted_orgs")
				assert.GreaterOrEqual(t, strings.Count(pageStmt, "eventstore.permitted_orgs"), 2)
			}
			if tt.args.queries.Offset > 0 {
				assert.Contains(t, inner, fmt.Sprintf("OFFSET %d", tt.args.queries.Offset))
			}
			if len(tt.args.queries.Queries) == 1 && tt.args.queries.Queries[0] == loginNameQuery {
				assert.Contains(t, inner, "login_name_matches")
				assert.GreaterOrEqual(t, strings.Count(pageStmt, "login_name_matches"), 2)
			}
			if len(tt.args.queries.Queries) > 0 && tt.args.queries.Queries[0] == loginNameContainsQuery {
				matches := " = ANY(ARRAY(SELECT projections.login_names3.user_id FROM projections.login_names3" +
					" WHERE projections.login_names3.instance_id = $%d AND projections.login_names3.resource_owner = $%d" +
					" AND LOWER(projections.login_names3.login_name) LIKE $%d))"
				assert.Contains(t, pageStmt, "(SELECT COUNT(*) FROM projections.users14 WHERE projections.users14.instance_id = $1 AND projections.users14.id"+fmt.Sprintf(matches, 2, 3, 4))
				assert.Contains(t, inner, "projections.users14.instance_id = $6 AND projections.users14.id"+fmt.Sprintf(matches, 7, 8, 9))
				assert.NotContains(t, pageStmt, "projections.login_names3.user_id = projections.users14.id")
			}

			client, mock, err := sqlmock.New(
				sqlmock.QueryMatcherOption(sqlmock.QueryMatcherEqual),
				sqlmock.ValueConverterOption(new(db_mock.TypeConverter)),
			)
			require.NoError(t, err)
			defer client.Close()

			pageRows := sqlmock.NewRows(usersCols)
			for _, row := range tt.pageRows {
				pageRows.AddRow(row...)
			}
			mock.ExpectQuery(pageStmt).WithArgs(toDriverValues(pageArgs)...).WillReturnRows(pageRows)

			mock.ExpectQuery(latestStmt).WithArgs(toDriverValues(latestArgs)...).WillReturnRows(
				sqlmock.NewRows([]string{"event_date", "position", "last_updated"}),
			)

			q := &Queries{client: &database.DB{DB: client}}
			got, err := q.searchUsers(tt.args.ctx, cloneUserSearchQueries(tt.args.queries), tt.args.permissionCheckV2)
			require.NoError(t, err)
			require.NotNil(t, got)
			assert.Equal(t, tt.wantCount, got.Count)
			assert.Equal(t, tt.wantUsers, got.Users)
			assert.NoError(t, mock.ExpectationsWereMet())
		})
	}
}

func TestQueries_CountUsers_AppliesFilters(t *testing.T) {
	ctx := authz.WithInstanceID(t.Context(), "inst-1")
	orgQuery, err := NewUserResourceOwnerSearchQuery("org1", TextEquals)
	require.NoError(t, err)
	queries := &UserSearchQueries{Queries: []SearchQuery{orgQuery}}

	stmt, args := mustUsersCountSQL(t, ctx, queries, false)
	assert.Contains(t, stmt, "resource_owner")
	assert.Contains(t, args, "org1")

	client, mock, err := sqlmock.New(
		sqlmock.QueryMatcherOption(sqlmock.QueryMatcherEqual),
		sqlmock.ValueConverterOption(new(db_mock.TypeConverter)),
	)
	require.NoError(t, err)
	defer client.Close()

	mock.ExpectQuery(stmt).WithArgs(toDriverValues(args)...).WillReturnRows(
		sqlmock.NewRows(countUsersCols).AddRow(uint64(7)),
	)

	q := &Queries{client: &database.DB{DB: client}}
	got, err := q.CountUsers(ctx, queries)
	require.NoError(t, err)
	assert.Equal(t, uint64(7), got)
	assert.NoError(t, mock.ExpectationsWereMet())
}

func TestQueries_CountUsers_LoginNamePatternIsUncorrelated(t *testing.T) {
	ctx := authz.WithInstanceID(t.Context(), "inst-1")
	loginNameQuery, err := NewUserLoginNameExistsQuery("User", TextContainsIgnoreCase)
	require.NoError(t, err)
	orgQuery, err := NewUserResourceOwnerSearchQuery("org1", TextEquals)
	require.NoError(t, err)
	queries := &UserSearchQueries{Queries: []SearchQuery{loginNameQuery, orgQuery}}

	client, mock, err := sqlmock.New(
		sqlmock.QueryMatcherOption(sqlmock.QueryMatcherEqual),
		sqlmock.ValueConverterOption(new(db_mock.TypeConverter)),
	)
	require.NoError(t, err)
	defer client.Close()

	// The matching user IDs are read once per statement, for the
	// organization only, instead of once per user.
	mock.ExpectQuery(
		"SELECT COUNT(*) FROM projections.users14"+
			" WHERE projections.users14.instance_id = $1"+
			" AND projections.users14.id = ANY(ARRAY("+
			"SELECT projections.login_names3.user_id FROM projections.login_names3"+
			" WHERE projections.login_names3.instance_id = $2"+
			" AND projections.login_names3.resource_owner = $3"+
			" AND LOWER(projections.login_names3.login_name) LIKE $4))"+
			" AND projections.users14.resource_owner = $5",
	).WithArgs("inst-1", "inst-1", "org1", "%user%", "org1").WillReturnRows(
		sqlmock.NewRows(countUsersCols).AddRow(uint64(3)),
	)

	q := &Queries{client: &database.DB{DB: client}}
	got, err := q.CountUsers(ctx, queries)
	require.NoError(t, err)
	assert.Equal(t, uint64(3), got)
	assert.NoError(t, mock.ExpectationsWereMet())
}

func cloneUserSearchQueries(q *UserSearchQueries) *UserSearchQueries {
	cloned := *q
	if q.Queries != nil {
		cloned.Queries = append([]SearchQuery(nil), q.Queries...)
	}
	cloned.sortingConsumed = false
	return &cloned
}

func mustUsersCountSQL(t *testing.T, ctx context.Context, queries *UserSearchQueries, permissionCheckV2 bool) (string, []any) {
	t.Helper()
	builder, _ := queries.prepareUsersCountQuery(ctx, permissionCheckV2)
	stmt, args, err := builder.ToSql()
	require.NoError(t, err)
	return stmt, args
}

func mustUsersPageSQL(t *testing.T, ctx context.Context, queries *UserSearchQueries, permissionCheckV2 bool) (string, []any) {
	t.Helper()
	builder, _ := queries.prepareUsersQuery(ctx, permissionCheckV2)
	stmt, args, err := builder.ToSql()
	require.NoError(t, err)
	return stmt, args
}

func mustLatestUserStateSQL(t *testing.T, instanceID string) (string, []any) {
	t.Helper()
	query, _ := prepareLatestState()
	stmt, args, err := query.
		Where(sq.Or{sq.Eq{CurrentStateColProjectionName.identifier(): userTable.name}}).
		Where(sq.Eq{CurrentStateColInstanceID.identifier(): instanceID}).
		OrderBy(CurrentStateColEventDate.identifier() + " DESC").
		ToSql()
	require.NoError(t, err)
	return stmt, args
}

func toDriverValues(args []any) []driver.Value {
	vals := make([]driver.Value, len(args))
	for i, arg := range args {
		vals[i] = arg
	}
	return vals
}

func humanUsersQueryRow(count uint64) []driver.Value {
	return []driver.Value{
		"id",
		testNow,
		testNow,
		"resource_owner",
		uint64(20211108),
		domain.UserStateActive,
		domain.UserTypeHuman,
		"username",
		database.TextArray[string]{"login_name1", "login_name2"},
		"login_name1",
		"id",
		"first_name",
		"last_name",
		"nick_name",
		"display_name",
		"de",
		domain.GenderUnspecified,
		"avatar_key",
		"email",
		true,
		"phone",
		true,
		true,
		testNow,
		testNow,
		nil,
		nil,
		nil,
		nil,
		nil,
		"id",
		count,
	}
}

func expectedHumanUser() *User {
	return &User{
		ID:                 "id",
		CreationDate:       testNow,
		ChangeDate:         testNow,
		ResourceOwner:      "resource_owner",
		Sequence:           20211108,
		State:              domain.UserStateActive,
		Type:               domain.UserTypeHuman,
		Username:           "username",
		LoginNames:         database.TextArray[string]{"login_name1", "login_name2"},
		PreferredLoginName: "login_name1",
		Human: &Human{
			FirstName:              "first_name",
			LastName:               "last_name",
			NickName:               "nick_name",
			DisplayName:            "display_name",
			AvatarKey:              "avatar_key",
			PreferredLanguage:      language.German,
			Gender:                 domain.GenderUnspecified,
			Email:                  "email",
			IsEmailVerified:        true,
			Phone:                  "phone",
			IsPhoneVerified:        true,
			PasswordChangeRequired: true,
			PasswordChanged:        testNow,
			MFAInitSkipped:         testNow,
		},
	}
}
