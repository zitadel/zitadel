package command

import (
	"context"
	"slices"
	"time"

	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/repository/user"
)

type HumanPasswordWriteModel struct {
	eventstore.WriteModel

	EncodedHash          string
	SecretChangeRequired bool

	Code                     *crypto.CryptoValue
	CodeCreationDate         time.Time
	CodeExpiry               time.Duration
	PasswordCheckFailedCount uint64
	GeneratorID              string
	VerificationID           string

	UserState domain.UserState

	// checksAfterSequence limits the password checks to the ones after the last reset of the failed count.
	checksAfterSequence uint64
	// hashEventsAfterSequence limits the password hash events to the ones from the last password change on;
	// 0 loads all of them.
	hashEventsAfterSequence uint64
}

// humanPasswordBoundsLookupLimit is the number of most recent reset events
// [lastHumanPasswordLoadBounds] looks at to find the last password change.
// Every successful password check is a reset as well, so the last change is only found if it is among the most recent resets.
// The limit keeps the lookup short for users who log in often but never change their password:
// without it, the lookup would scan their whole history to find out there is no change.
const humanPasswordBoundsLookupLimit = 10

// passwordLoadBounds receives the last resets of the failed count, newest first.
type passwordLoadBounds struct{ checksAfter, hashEventsAfter uint64 }

func (b *passwordLoadBounds) AppendEvents(events ...eventstore.Event) {
	for _, event := range events {
		if b.checksAfter == 0 {
			b.checksAfter = event.Sequence()
		}
		if b.hashEventsAfter == 0 && slices.Contains(humanPasswordChangedEventTypes, event.Type()) {
			// the last change itself must be loaded
			b.hashEventsAfter = event.Sequence() - 1
		}
	}
}

func (*passwordLoadBounds) Reduce() error { return nil }

// lastHumanPasswordLoadBounds returns the (aggregate) sequences after which the password checks
// and the password hash events of the user have to be loaded, both exclusive, 0 meaning unbounded:
// the last reset of the failed password check count and the one before the last password change.
// The sequence is used instead of the position, as historical positions can disagree with the sequence order.
// If the last change is not among the last [humanPasswordBoundsLookupLimit] resets, the hash events are unbounded.
//
// The lookup must not use [eventstore.SearchQueryBuilder.ForceCustomPlan]: the custom plan can read all the resets
// of the user and sort them, the generic plan stops at the limit.
func lastHumanPasswordLoadBounds(ctx context.Context, es *eventstore.Eventstore, userID string) (checksAfter, hashEventsAfter uint64, err error) {
	var b passwordLoadBounds
	err = es.FilterToReducer(ctx, eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		OrderDesc().
		Limit(humanPasswordBoundsLookupLimit).
		AddQuery().
		AggregateTypes(user.AggregateType).
		AggregateIDs(userID).
		EventTypes(humanPasswordCheckResetEventTypes...).
		Builder(),
		&b,
	)
	return b.checksAfter, b.hashEventsAfter, err
}

// loadHumanPasswordWriteModel loads the password state of the user,
// but only the password checks since the last reset of the failed count
// and the password hash events since the last password change,
// so the cost doesn't grow with every login or password change of the user.
func loadHumanPasswordWriteModel(ctx context.Context, es *eventstore.Eventstore, userID, resourceOwner string) (*HumanPasswordWriteModel, error) {
	wm := NewHumanPasswordWriteModel(userID, resourceOwner)
	var err error
	wm.checksAfterSequence, wm.hashEventsAfterSequence, err = lastHumanPasswordLoadBounds(ctx, es, userID)
	if err != nil {
		return nil, err
	}
	if err = es.FilterToQueryReducer(ctx, wm); err != nil {
		return nil, err
	}
	return wm, nil
}

func (wm *HumanPasswordWriteModel) GetUserState() domain.UserState {
	return wm.UserState
}

func (wm *HumanPasswordWriteModel) GetPasswordCheckFailedCount() uint64 {
	return wm.PasswordCheckFailedCount
}

func (wm *HumanPasswordWriteModel) GetEncodedHash() string {
	return wm.EncodedHash
}

func (wm *HumanPasswordWriteModel) GetResourceOwner() string {
	return wm.ResourceOwner
}

func (wm *HumanPasswordWriteModel) GetWriteModel() *eventstore.WriteModel {
	return &wm.WriteModel
}

func NewHumanPasswordWriteModel(userID, resourceOwner string) *HumanPasswordWriteModel {
	return &HumanPasswordWriteModel{
		WriteModel: eventstore.WriteModel{
			AggregateID:   userID,
			ResourceOwner: resourceOwner,
		},
	}
}

func (wm *HumanPasswordWriteModel) Reduce() error {
	for _, event := range wm.Events {
		switch e := event.(type) {
		case *user.HumanAddedEvent:
			wm.Code = nil
			wm.CodeCreationDate = time.Time{}
			wm.CodeExpiry = 0
			wm.PasswordCheckFailedCount = 0
			wm.GeneratorID = ""
			wm.VerificationID = ""
			wm.EncodedHash = crypto.SecretOrEncodedHash(e.Secret, e.EncodedHash)
			wm.SecretChangeRequired = e.ChangeRequired
			wm.UserState = domain.UserStateActive
		case *user.HumanRegisteredEvent:
			wm.Code = nil
			wm.CodeCreationDate = time.Time{}
			wm.CodeExpiry = 0
			wm.PasswordCheckFailedCount = 0
			wm.GeneratorID = ""
			wm.VerificationID = ""
			wm.EncodedHash = crypto.SecretOrEncodedHash(e.Secret, e.EncodedHash)
			wm.SecretChangeRequired = e.ChangeRequired
			wm.UserState = domain.UserStateActive
		case *user.MachineAddedEvent:
			wm.Code = nil
			wm.CodeCreationDate = time.Time{}
			wm.CodeExpiry = 0
			wm.PasswordCheckFailedCount = 0
			wm.GeneratorID = ""
			wm.VerificationID = ""
			wm.EncodedHash = ""
			wm.SecretChangeRequired = false
			wm.UserState = domain.UserStateUnspecified
		case *user.HumanInitialCodeAddedEvent:
			wm.UserState = domain.UserStateInitial
		case *user.HumanInitializedCheckSucceededEvent:
			wm.UserState = domain.UserStateActive
		case *user.HumanPasswordChangedEvent:
			wm.EncodedHash = crypto.SecretOrEncodedHash(e.Secret, e.EncodedHash)
			wm.SecretChangeRequired = e.ChangeRequired
			wm.Code = nil
			wm.PasswordCheckFailedCount = 0
		case *user.HumanPasswordCodeAddedEvent:
			wm.Code = e.Code
			wm.CodeCreationDate = e.CreationDate()
			wm.CodeExpiry = e.Expiry
			wm.GeneratorID = e.GeneratorID
		case *user.HumanPasswordCodeSentEvent:
			wm.GeneratorID = e.GeneratorInfo.GetID()
			wm.VerificationID = e.GeneratorInfo.GetVerificationID()
		case *user.HumanEmailVerifiedEvent:
			if wm.UserState == domain.UserStateInitial {
				wm.UserState = domain.UserStateActive
			}
		case *user.HumanPasswordCheckFailedEvent:
			wm.PasswordCheckFailedCount += 1
		case *user.HumanPasswordCheckSucceededEvent:
			wm.PasswordCheckFailedCount = 0
		case *user.UserLockedEvent:
			wm.UserState = domain.UserStateLocked
		case *user.UserUnlockedEvent:
			wm.PasswordCheckFailedCount = 0
			if wm.UserState != domain.UserStateDeleted {
				wm.UserState = domain.UserStateActive
			}
		case *user.UserRemovedEvent:
			wm.EncodedHash = ""
			wm.SecretChangeRequired = false
			wm.Code = nil
			wm.CodeCreationDate = time.Time{}
			wm.CodeExpiry = 0
			wm.PasswordCheckFailedCount = 0
			wm.GeneratorID = ""
			wm.VerificationID = ""
			wm.UserState = domain.UserStateDeleted
		case *user.HumanPasswordHashUpdatedEvent:
			wm.EncodedHash = e.EncodedHash
		}
	}
	return wm.WriteModel.Reduce()
}

// humanPasswordStateEventTypes are the events which define the password state of a user,
// except for the password hash changes (see [humanPasswordHashEventTypes])
// and the password checks (see [humanPasswordCheckEventTypes]).
var humanPasswordStateEventTypes = []eventstore.EventType{
	user.HumanAddedType,
	user.HumanRegisteredType,
	user.MachineAddedEventType,
	user.HumanInitialCodeAddedType,
	user.HumanInitializedCheckSucceededType,
	user.HumanPasswordCodeAddedType,
	user.HumanPasswordCodeSentType,
	user.HumanEmailVerifiedType,
	user.UserRemovedType,
	user.UserLockedType,
	user.UserUnlockedType,
	user.UserV1AddedType,
	user.UserV1RegisteredType,
	user.UserV1InitialCodeAddedType,
	user.UserV1InitializedCheckSucceededType,
	user.UserV1PasswordCodeAddedType,
	user.UserV1PasswordCodeSentType,
	user.UserV1EmailVerifiedType,
}

// humanPasswordChangedEventTypes are the password changes.
// A change overwrites everything the earlier hash events set in [HumanPasswordWriteModel.Reduce]
// and [UserV2WriteModel.Reduce] (the hash, whether a change is required, the code and the failed check count).
var humanPasswordChangedEventTypes = []eventstore.EventType{
	user.HumanPasswordChangedType,
	user.UserV1PasswordChangedType,
}

// humanPasswordHashEventTypes are the events which only set the password hash of a user (and the related state).
// They can be created on every login (e.g. an application setting the password on every login),
// so only the ones from the last password change on are loaded.
var humanPasswordHashEventTypes = append(slices.Clone(humanPasswordChangedEventTypes),
	user.HumanPasswordHashUpdatedType,
)

// humanPasswordCheckEventTypes are the password check events.
// They are created on every password check and therefore grow with every login of a user.
var humanPasswordCheckEventTypes = []eventstore.EventType{
	user.HumanPasswordCheckFailedType,
	user.HumanPasswordCheckSucceededType,
	user.UserV1PasswordCheckFailedType,
	user.UserV1PasswordCheckSucceededType,
}

// humanPasswordCheckResetEventTypes are the events which reset the
// [HumanPasswordWriteModel.PasswordCheckFailedCount] to 0.
var humanPasswordCheckResetEventTypes = []eventstore.EventType{
	user.HumanAddedType,
	user.HumanRegisteredType,
	user.MachineAddedEventType,
	user.HumanPasswordChangedType,
	user.HumanPasswordCheckSucceededType,
	user.UserRemovedType,
	user.UserUnlockedType,
	user.UserV1AddedType,
	user.UserV1RegisteredType,
	user.UserV1PasswordChangedType,
	user.UserV1PasswordCheckSucceededType,
}

func (wm *HumanPasswordWriteModel) Query() *eventstore.SearchQueryBuilder {
	// Only the password checks after the last reset of the failed count
	// and the password hash events from the last password change on are relevant.
	// This prevents loading the whole (constantly growing) login and password history of the user.
	// The custom plan prevents the database from reading that history to find the few relevant events.
	query := eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		ForceCustomPlan().
		AddQuery().
		AggregateTypes(user.AggregateType).
		AggregateIDs(wm.AggregateID).
		EventTypes(humanPasswordStateEventTypes...).
		Builder().
		AddQuery().
		AggregateTypes(user.AggregateType).
		AggregateIDs(wm.AggregateID).
		EventTypes(humanPasswordHashEventTypes...).
		SequenceGreater(wm.hashEventsAfterSequence).
		Builder().
		AddQuery().
		AggregateTypes(user.AggregateType).
		AggregateIDs(wm.AggregateID).
		EventTypes(humanPasswordCheckEventTypes...).
		SequenceGreater(wm.checksAfterSequence).
		Builder()

	if wm.ResourceOwner != "" {
		query.ResourceOwner(wm.ResourceOwner)
	}
	// On a reload (e.g. the recheck after a password verification) only new events are loaded.
	// The events up to the last reset are already reduced or not relevant,
	// so the reload doesn't need to scan the checks between the last reduced event and the reset.
	if wm.ProcessedSequence != 0 {
		query.SequenceGreater(max(wm.ProcessedSequence, wm.checksAfterSequence))
	}
	return query
}
