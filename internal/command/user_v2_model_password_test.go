package command

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/text/language"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/eventstore/repository"
	"github.com/zitadel/zitadel/internal/repository/user"
)

func TestUserV2WriteModel_Query_passwordChecks(t *testing.T) {
	t.Run("without password, no password checks", func(t *testing.T) {
		query := NewUserHumanWriteModel("user1", "org1", true, true, true, false, true, true, true).Query()

		require.Len(t, query.GetQueries(), 1)
		for _, eventType := range slices.Concat(humanPasswordHashEventTypes, humanPasswordCheckEventTypes) {
			assert.NotContains(t, query.GetQueries()[0].GetEventTypes(), eventType)
		}
		assert.False(t, query.GetForceCustomPlan())
	})
	for _, bounds := range [][2]uint64{{0, 0}, {42, 0}, {42, 39}} {
		checksAfterSequence, hashEventsAfterSequence := bounds[0], bounds[1]
		t.Run(fmt.Sprintf("with password, only password checks after sequence %d and hash events after sequence %d", checksAfterSequence, hashEventsAfterSequence), func(t *testing.T) {
			wm := NewUserHumanWriteModel("user1", "org1", true, true, true, true, true, true, true)
			wm.passwordChecksAfterSequence = checksAfterSequence
			wm.passwordHashEventsAfterSequence = hashEventsAfterSequence
			query := wm.Query()

			require.Len(t, query.GetQueries(), 3)
			state, hashes, checks := query.GetQueries()[0], query.GetQueries()[1], query.GetQueries()[2]
			for _, eventType := range slices.Concat(humanPasswordHashEventTypes, humanPasswordCheckEventTypes) {
				assert.NotContains(t, state.GetEventTypes(), eventType)
			}
			assert.Contains(t, state.GetEventTypes(), user.HumanPasswordCodeAddedType, "password codes are not bounded")
			assert.Zero(t, state.GetSequenceGreater())

			assert.Equal(t, []string{"user1"}, hashes.GetAggregateIDs())
			assert.ElementsMatch(t, humanPasswordHashEventTypes, hashes.GetEventTypes())
			assert.Equal(t, hashEventsAfterSequence, hashes.GetSequenceGreater())

			assert.Equal(t, []string{"user1"}, checks.GetAggregateIDs())
			assert.ElementsMatch(t, humanPasswordCheckEventTypes, checks.GetEventTypes())
			assert.Equal(t, checksAfterSequence, checks.GetSequenceGreater())
			assert.Equal(t, "org1", query.GetResourceOwner())
			assert.True(t, query.GetForceCustomPlan(), "a generic plan reads all the events of the user")
		})
	}
	t.Run("reload only loads new events", func(t *testing.T) {
		wm := NewUserHumanWriteModel("user1", "org1", false, false, false, true, false, false, false)
		assert.Zero(t, wm.Query().GetEventSequenceGreater())

		wm.ProcessedSequence = 7
		assert.Equal(t, uint64(7), wm.Query().GetEventSequenceGreater())

		// the checks up to the reset are not loaded, the reload doesn't need to scan them
		wm.passwordChecksAfterSequence = 42
		assert.Equal(t, uint64(42), wm.Query().GetEventSequenceGreater())

		wm.ProcessedSequence = 50
		assert.Equal(t, uint64(50), wm.Query().GetEventSequenceGreater())
	})
}

// Test_userV2WriteModel_passwordCheckResetEventTypes ensures that the reset event types used to bound the
// password checks are exactly the events which reset the failed password check count in [UserV2WriteModel.Reduce].
func Test_userV2WriteModel_passwordCheckResetEventTypes(t *testing.T) {
	ctx := context.Background()
	userAgg := &user.NewAggregate("user1", "org1").Aggregate
	failed := eventFromEventPusher(user.NewHumanPasswordCheckFailedEvent(ctx, userAgg, nil))
	// only the password option (plus the human and state events, which are always loaded),
	// as e.g. the metadata events can't be reduced without payload
	newWriteModel := func() *UserV2WriteModel {
		return NewUserHumanWriteModel("user1", "org1", false, false, false, true, false, false, false)
	}

	var queried []eventstore.EventType
	for _, query := range newWriteModel().Query().GetQueries() {
		queried = append(queried, query.GetEventTypes()...)
	}
	humanResetTypes := slices.DeleteFunc(slices.Clone(humanPasswordCheckResetEventTypes), func(eventType eventstore.EventType) bool {
		return eventType == user.MachineAddedEventType
	})
	assert.Subset(t, queried, humanResetTypes, "reset events must be loaded by the write model")

	for _, eventType := range queried {
		t.Run(string(eventType), func(t *testing.T) {
			event := &repository.Event{
				AggregateID:   "user1",
				AggregateType: user.AggregateType,
				ResourceOwner: sql.NullString{String: "org1", Valid: true},
				Typ:           eventType,
				Data:          []byte("{}"),
			}
			es := expectEventstore(expectFilter(failed, failed, event))(t)
			wm := newWriteModel()
			require.NoError(t, es.FilterToQueryReducer(ctx, wm))

			isReset := slices.Contains(humanPasswordCheckResetEventTypes, eventType)
			assert.Equal(t, isReset, wm.PasswordCheckFailedCount == 0, "failed count after event: %d", wm.PasswordCheckFailedCount)
		})
	}
}

func TestCommands_UserHumanWriteModel_onlyLoadsPasswordEventsSinceLastResetAndChange(t *testing.T) {
	ctx := context.Background()
	userAgg := &user.NewAggregate("user1", "org1").Aggregate

	resetEvent := eventFromEventPusher(user.NewHumanPasswordCheckSucceededEvent(ctx, userAgg, nil))
	resetEvent.Seq = 42
	changedEvent := eventFromEventPusher(user.NewHumanPasswordChangedEvent(ctx, userAgg, "$plain$x$changed", false, ""))
	changedEvent.Seq = 30
	failedEvent := eventFromEventPusher(user.NewHumanPasswordCheckFailedEvent(ctx, userAgg, nil))
	failedEvent.Seq = 43

	c := &Commands{
		eventstore: expectEventstore(
			// last resets of the failed password check count, including the last password change
			expectFilterQuery(
				func(query *eventstore.SearchQueryBuilder) {
					assert.True(t, query.GetDesc())
					assert.Equal(t, uint64(humanPasswordBoundsLookupLimit), query.GetLimit())
					require.Len(t, query.GetQueries(), 1)
					assert.ElementsMatch(t, humanPasswordCheckResetEventTypes, query.GetQueries()[0].GetEventTypes())
				},
				resetEvent,
				changedEvent,
			),
			// user, the password hash events from the last change on and the password checks after the reset
			expectFilterQuery(
				func(query *eventstore.SearchQueryBuilder) {
					require.Len(t, query.GetQueries(), 3)
					assert.Zero(t, query.GetQueries()[0].GetSequenceGreater())
					assert.Equal(t, uint64(29), query.GetQueries()[1].GetSequenceGreater())
					assert.Equal(t, uint64(42), query.GetQueries()[2].GetSequenceGreater())
				},
				eventFromEventPusher(newAddHumanEvent("$plain$x$password", false, true, "", language.English)),
				changedEvent,
				failedEvent,
			),
		)(t),
	}

	wm, err := c.UserHumanWriteModel(ctx, "user1", "org1", false, false, false, true, false, false, false)
	require.NoError(t, err)
	assert.Equal(t, uint64(1), wm.PasswordCheckFailedCount)
	assert.Equal(t, "$plain$x$changed", wm.PasswordEncodedHash)
}

// Test_userV2WriteModel_passwordHashEventTypes ensures that skipping the hash events before the last password change
// doesn't change the state reduced by [UserV2WriteModel.Reduce]: a change must overwrite everything the hash events set.
func Test_userV2WriteModel_passwordHashEventTypes(t *testing.T) {
	ctx := context.Background()
	userAgg := &user.NewAggregate("user1", "org1").Aggregate
	newWriteModel := func() *UserV2WriteModel {
		return NewUserHumanWriteModel("user1", "org1", false, false, false, true, false, false, false)
	}

	added := eventFromEventPusher(newAddHumanEvent("$plain$x$initial", true, true, "", language.English))
	codeAdded := eventFromEventPusher(user.NewHumanPasswordCodeAddedEvent(ctx, userAgg, nil, time.Hour, domain.NotificationTypeEmail, "", ""))
	older := []eventstore.Event{
		eventFromEventPusher(user.NewHumanPasswordChangedEvent(ctx, userAgg, "$plain$x$first", true, "")),
		eventFromEventPusher(user.NewHumanPasswordHashUpdatedEvent(ctx, userAgg, "$plain$x$updated")),
		eventFromEventPusher(user.NewHumanPasswordCheckFailedEvent(ctx, userAgg, nil)),
	}
	for _, changed := range []eventstore.Event{
		eventFromEventPusher(user.NewHumanPasswordChangedEvent(ctx, userAgg, "$plain$x$last", false, "")),
		&repository.Event{
			AggregateID:   "user1",
			AggregateType: user.AggregateType,
			ResourceOwner: sql.NullString{String: "org1", Valid: true},
			Typ:           user.UserV1PasswordChangedType,
			Data:          []byte(`{"encodedHash":"$plain$x$last"}`),
		},
	} {
		t.Run(string(changed.Type()), func(t *testing.T) {
			all := newWriteModel()
			require.NoError(t, expectEventstore(expectFilter(slices.Concat([]eventstore.Event{added}, older, []eventstore.Event{codeAdded, changed})...))(t).FilterToQueryReducer(ctx, all))

			bounded := newWriteModel()
			require.NoError(t, expectEventstore(expectFilter(added, codeAdded, changed))(t).FilterToQueryReducer(ctx, bounded))

			assert.Equal(t, "$plain$x$last", bounded.PasswordEncodedHash)
			assert.Equal(t, all.PasswordEncodedHash, bounded.PasswordEncodedHash)
			assert.Equal(t, all.PasswordChangeRequired, bounded.PasswordChangeRequired)
			assert.Equal(t, all.PasswordCode, bounded.PasswordCode)
			assert.Equal(t, all.PasswordCodeCreationDate, bounded.PasswordCodeCreationDate)
			assert.Equal(t, all.PasswordCodeExpiry, bounded.PasswordCodeExpiry)
			assert.Equal(t, all.PasswordCodeGeneratorID, bounded.PasswordCodeGeneratorID)
			assert.Equal(t, all.PasswordCodeVerificationID, bounded.PasswordCodeVerificationID)
			assert.Equal(t, all.PasswordCheckFailedCount, bounded.PasswordCheckFailedCount)
			assert.Equal(t, all.UserState, bounded.UserState)
		})
	}
}

func TestCommands_UserHumanWriteModel_withoutPasswordNoResetLookup(t *testing.T) {
	ctx := context.Background()
	c := &Commands{
		eventstore: expectEventstore(
			expectFilterQuery(
				func(query *eventstore.SearchQueryBuilder) {
					assert.False(t, query.GetDesc())
					require.Len(t, query.GetQueries(), 1)
				},
				eventFromEventPusher(newAddHumanEvent("$plain$x$password", false, true, "", language.English)),
			),
		)(t),
	}

	_, err := c.UserHumanWriteModel(ctx, "user1", "org1", true, false, false, false, false, false, false)
	require.NoError(t, err)
}
