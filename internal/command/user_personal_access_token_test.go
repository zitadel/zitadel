package command

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"go.uber.org/mock/gomock"

	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/eventstore/v1/models"
	"github.com/zitadel/zitadel/internal/id"
	id_mock "github.com/zitadel/zitadel/internal/id/mock"
	"github.com/zitadel/zitadel/internal/repository/user"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestCommands_AddPersonalAccessToken(t *testing.T) {
	type fields struct {
		eventstore   *eventstore.Eventstore
		idGenerator  id.Generator
		keyAlgorithm crypto.EncryptionAlgorithm
	}
	type args struct {
		ctx context.Context
		pat *PersonalAccessToken
	}
	type res struct {
		want  *domain.ObjectDetails
		token string
		err   func(error) bool
	}
	tests := []struct {
		name   string
		fields fields
		args   args
		res    res
	}{
		{
			"user does not exist, error",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(),
				),
				idGenerator: id_mock.NewIDGeneratorExpectIDs(t, "token1"),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					Scopes:         []string{"openid"},
					ExpirationDate: time.Time{},
				},
			},
			res{
				err: zerrors.IsPreconditionFailed,
			},
		},
		{
			"user type not allowed, error",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
				),
				idGenerator: id_mock.NewIDGeneratorExpectIDs(t, "token1"),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeHuman,
				},
			},
			res{
				err: zerrors.IsPreconditionFailed,
			},
		},
		{
			"invalid expiration date, error",
			fields{
				idGenerator: id_mock.NewIDGeneratorExpectIDs(t, "token1"),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					Scopes:         []string{"openid"},
					ExpirationDate: time.Now().Add(-24 * time.Hour),
				},
			},
			res{
				err: zerrors.IsErrorInvalidArgument,
			},
		},
		{
			"no userID, error",
			fields{
				idGenerator: id_mock.NewIDGeneratorExpectIDs(t, "token1"),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "",
						ResourceOwner: "org1",
					},
					Scopes:         []string{"openid"},
					ExpirationDate: time.Time{},
				},
			},
			res{
				err: zerrors.IsErrorInvalidArgument,
			},
		},
		{
			"no resourceowner, error",
			fields{
				idGenerator: id_mock.NewIDGeneratorExpectIDs(t, "token1"),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "",
					},
					Scopes:         []string{"openid"},
					ExpirationDate: time.Time{},
				},
			},
			res{
				err: zerrors.IsErrorInvalidArgument,
			},
		},
		{
			"token added",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectFilter(),
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org1").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org1",
				},
				token: "token1:user1",
			},
		},
		{
			"token added with ID",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectFilter(),
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org1").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					TokenID:         "token1",
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org1",
				},
				token: "token1:user1",
			},
		},
		{
			"user created again in another organization, error",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org2").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectFilter(),
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org2").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectFilter(),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org2",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				err: func(err error) bool {
					return errors.Is(err, zerrors.ThrowPreconditionFailed(nil, "COMMAND-Pq7xd", "Errors.User.IDAmbiguous"))
				},
			},
		},
		{
			"user created again in another organization, no permission",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						machineAddedEventWithPosition("user1", "org2", 2),
					),
					// a check of the duplicate before the permission check would fail on these events
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 2),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID: "user1",
					},
					PermissionCheck: func(_, _ string) error {
						return zerrors.ThrowPermissionDenied(nil, "TEST-perm", "Errors.PermissionDenied")
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				err: zerrors.IsPermissionDenied,
			},
		},
		{
			"user removed and created again in another organization, permission checked on the new organization",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						eventFromEventPusherWithPosition(
							user.NewUserRemovedEvent(context.Background(), &user.NewAggregate("user1", "org1").Aggregate, "username", nil, true),
							2,
						),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						eventFromEventPusherWithPosition(
							user.NewUserRemovedEvent(context.Background(), &user.NewAggregate("user1", "org1").Aggregate, "username", nil, true),
							2,
						),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID: "user1",
					},
					// the caller has permissions in org1 only
					PermissionCheck: func(resourceOwner, _ string) error {
						if resourceOwner != "org1" {
							return zerrors.ThrowPermissionDenied(nil, "TEST-perm", "Errors.PermissionDenied")
						}
						return nil
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				err: zerrors.IsPermissionDenied,
			},
		},
		{
			"user created again after the first organization was removed, permission checked on the new organization",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(
						orgRemovedEventWithPosition("org1", 2),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org2").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID: "user1",
					},
					// the caller has permissions in org2 only
					PermissionCheck: func(resourceOwner, _ string) error {
						if resourceOwner != "org2" {
							return zerrors.ThrowPermissionDenied(nil, "TEST-perm", "Errors.PermissionDenied")
						}
						return nil
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org2",
				},
				token: "token1:user1",
			},
		},
		{
			"user created again in another organization after the first organization was removed, token added",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(),
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 3),
					),
					expectFilter(
						orgRemovedEventWithPosition("org1", 2),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org2").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org2",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org2",
				},
				token: "token1:user1",
			},
		},
		{
			"user created in four organizations and the first three removed, all at one position, token added",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						withInTxOrder(machineAddedEventWithPosition("user1", "org4", 1), 7),
					),
					expectFilter(),
					expectFilter(
						withInTxOrder(machineAddedEventWithPosition("user1", "org1", 1), 1),
						withInTxOrder(machineAddedEventWithPosition("user1", "org2", 1), 3),
						withInTxOrder(machineAddedEventWithPosition("user1", "org3", 1), 5),
						withInTxOrder(machineAddedEventWithPosition("user1", "org4", 1), 7),
					),
					expectFilter(
						withInTxOrder(orgRemovedEventWithPosition("org1", 1), 2),
						withInTxOrder(orgRemovedEventWithPosition("org2", 1), 4),
						withInTxOrder(orgRemovedEventWithPosition("org3", 1), 6),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org4").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org4",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org4",
				},
				token: "token1:user1",
			},
		},
		{
			"user created in four organizations and the first three removed, token added",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						machineAddedEventWithPosition("user1", "org4", 7),
					),
					expectFilter(),
					expectFilter(
						machineAddedEventWithPosition("user1", "org1", 1),
						machineAddedEventWithPosition("user1", "org2", 3),
						machineAddedEventWithPosition("user1", "org3", 5),
						machineAddedEventWithPosition("user1", "org4", 7),
					),
					expectFilter(
						orgRemovedEventWithPosition("org1", 2),
						orgRemovedEventWithPosition("org2", 4),
						orgRemovedEventWithPosition("org3", 6),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org4").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org4",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org4",
				},
				token: "token1:user1",
			},
		},
		{
			"user removed and created again in another organization, token added",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org2").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectFilter(),
					expectFilter(
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
						eventFromEventPusher(
							user.NewUserRemovedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"machine",
								nil,
								true,
							),
						),
						eventFromEventPusher(
							user.NewMachineAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org2").Aggregate,
								"machine",
								"Machine",
								"",
								true,
								domain.OIDCTokenTypeBearer,
							),
						),
					),
					expectPush(
						user.NewPersonalAccessTokenAddedEvent(context.Background(),
							&user.NewAggregate("user1", "org2").Aggregate,
							"token1",
							time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
							[]string{"openid"},
						),
					),
				),
				idGenerator:  id_mock.NewIDGeneratorExpectIDs(t, "token1"),
				keyAlgorithm: crypto.CreateMockEncryptionAlg(gomock.NewController(t)),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org2",
					},
					Scopes:          []string{"openid"},
					ExpirationDate:  time.Time{},
					AllowedUserType: domain.UserTypeMachine,
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org2",
				},
				token: "token1:user1",
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := &Commands{
				eventstore:    tt.fields.eventstore,
				idGenerator:   tt.fields.idGenerator,
				keyAlgorithm:  tt.fields.keyAlgorithm,
				authAlgorithm: &mockAuthCrypto{},
			}
			got, err := c.AddPersonalAccessToken(tt.args.ctx, tt.args.pat)
			if tt.res.err == nil {
				assert.NoError(t, err)
			}
			if tt.res.err != nil && !tt.res.err(err) {
				t.Errorf("got wrong err: %v ", err)
			}
			if tt.res.err == nil {
				assertObjectDetails(t, tt.res.want, got)
				assert.Equal(t, tt.res.token, tt.args.pat.Token)
			}
		})
	}
}

func TestCommands_RemovePersonalAccessToken(t *testing.T) {
	type fields struct {
		eventstore *eventstore.Eventstore
	}
	type args struct {
		ctx context.Context
		pat *PersonalAccessToken
	}
	type res struct {
		want *domain.ObjectDetails
		err  func(error) bool
	}
	tests := []struct {
		name   string
		fields fields
		args   args
		res    res
	}{
		{
			"token does not exist, error",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(),
				),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					TokenID: "token1",
				},
			},
			res{
				err: zerrors.IsNotFound,
			},
		},
		{
			"remove token, ok",
			fields{
				eventstore: eventstoreExpect(t,
					expectFilter(
						eventFromEventPusher(
							user.NewPersonalAccessTokenAddedEvent(context.Background(),
								&user.NewAggregate("user1", "org1").Aggregate,
								"token1",
								time.Date(9999, 12, 31, 23, 59, 59, 0, time.UTC),
								[]string{"openid"},
							),
						),
					),
					expectPush(
						user.NewPersonalAccessTokenRemovedEvent(context.Background(),
							&user.NewAggregate("user1", "org1").Aggregate,
							"token1",
						),
					),
				),
			},
			args{
				ctx: context.Background(),
				pat: &PersonalAccessToken{
					ObjectRoot: models.ObjectRoot{
						AggregateID:   "user1",
						ResourceOwner: "org1",
					},
					TokenID: "token1",
				},
			},
			res{
				want: &domain.ObjectDetails{
					ResourceOwner: "org1",
				},
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := &Commands{
				eventstore: tt.fields.eventstore,
			}
			got, err := c.RemovePersonalAccessToken(tt.args.ctx, tt.args.pat)
			if tt.res.err == nil {
				assert.NoError(t, err)
			}
			if tt.res.err != nil && !tt.res.err(err) {
				t.Errorf("got wrong err: %v ", err)
			}
			if tt.res.err == nil {
				assertObjectDetails(t, tt.res.want, got)
			}
		})
	}
}
