package webkey

import (
	"context"
	"encoding/json"

	"github.com/go-jose/go-jose/v4"

	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/zerrors"
)

const (
	UniqueWebKeyType = "web_key"
)

const (
	eventTypePrefix      = eventstore.EventType("web_key.")
	AddedEventType       = eventTypePrefix + "added"
	ActivatedEventType   = eventTypePrefix + "activated"
	DeactivatedEventType = eventTypePrefix + "deactivated"
	RemovedEventType     = eventTypePrefix + "removed"
)

type AddedEvent struct {
	*eventstore.BaseEvent `json:"-"`

	PrivateKey *crypto.CryptoValue
	// PublicKey is nil when this build cannot parse the stored key, see UnsupportedPublicKey.
	PublicKey  *jose.JSONWebKey
	Config     json.RawMessage
	ConfigType crypto.WebKeyConfigType
	// UnsupportedPublicKey is the stored public key when this build cannot parse it,
	// for example an ML-DSA key read by a binary built without ML-DSA support.
	// It is kept, rather than failing to decode the event, so the key's later
	// events still apply and the key can be deactivated and removed.
	UnsupportedPublicKey json.RawMessage
}

// addedEventPayload is the stored form of [AddedEvent].
type addedEventPayload struct {
	PrivateKey *crypto.CryptoValue     `json:"privateKey"`
	PublicKey  json.RawMessage         `json:"publicKey"`
	Config     json.RawMessage         `json:"config"`
	ConfigType crypto.WebKeyConfigType `json:"configType"`
}

func (e *AddedEvent) MarshalJSON() ([]byte, error) {
	publicKey, err := e.PublicKeyJSON()
	if err != nil {
		return nil, err
	}
	return json.Marshal(addedEventPayload{
		PrivateKey: e.PrivateKey,
		PublicKey:  publicKey,
		Config:     e.Config,
		ConfigType: e.ConfigType,
	})
}

func (e *AddedEvent) UnmarshalJSON(data []byte) error {
	var payload addedEventPayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return err
	}
	e.PrivateKey = payload.PrivateKey
	e.Config = payload.Config
	e.ConfigType = payload.ConfigType
	e.PublicKey, e.UnsupportedPublicKey = nil, nil
	if len(payload.PublicKey) == 0 || string(payload.PublicKey) == "null" {
		return nil
	}
	publicKey := new(jose.JSONWebKey)
	if err := json.Unmarshal(payload.PublicKey, publicKey); err != nil {
		e.UnsupportedPublicKey = payload.PublicKey
		return nil
	}
	e.PublicKey = publicKey
	return nil
}

// PublicKeyJSON is the public key as stored, whether or not this build can parse it.
func (e *AddedEvent) PublicKeyJSON() (json.RawMessage, error) {
	if e.PublicKey == nil {
		if e.UnsupportedPublicKey != nil {
			return e.UnsupportedPublicKey, nil
		}
		return json.RawMessage("null"), nil
	}
	return json.Marshal(e.PublicKey)
}

func (e *AddedEvent) Payload() interface{} {
	return e
}

func (e *AddedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return []*eventstore.UniqueConstraint{
		eventstore.NewAddEventUniqueConstraint(UniqueWebKeyType, e.Agg.ID, "Errors.WebKey.Duplicate"),
	}
}

func (e *AddedEvent) SetBaseEvent(base *eventstore.BaseEvent) {
	e.BaseEvent = base
}

func NewAddedEvent(
	ctx context.Context,
	aggregate *eventstore.Aggregate,
	privateKey *crypto.CryptoValue,
	publicKey *jose.JSONWebKey,
	config crypto.WebKeyConfig,
) (*AddedEvent, error) {
	configJson, err := json.Marshal(config)
	if err != nil {
		return nil, zerrors.ThrowInternal(err, "WEBKEY-IY9fa", "Errors.Internal")
	}
	return &AddedEvent{
		BaseEvent: eventstore.NewBaseEventForPush(
			ctx,
			aggregate,
			AddedEventType,
		),
		PrivateKey: privateKey,
		PublicKey:  publicKey,
		Config:     configJson,
		ConfigType: config.Type(),
	}, nil
}

type ActivatedEvent struct {
	*eventstore.BaseEvent `json:"-"`
}

func (e *ActivatedEvent) Payload() interface{} {
	return e
}

func (e *ActivatedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return nil
}

func (e *ActivatedEvent) SetBaseEvent(base *eventstore.BaseEvent) {
	e.BaseEvent = base
}

func NewActivatedEvent(
	ctx context.Context,
	aggregate *eventstore.Aggregate,
) *ActivatedEvent {
	return &ActivatedEvent{
		BaseEvent: eventstore.NewBaseEventForPush(
			ctx,
			aggregate,
			ActivatedEventType,
		),
	}
}

type DeactivatedEvent struct {
	*eventstore.BaseEvent `json:"-"`
}

func (e *DeactivatedEvent) Payload() interface{} {
	return e
}

func (e *DeactivatedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return nil
}

func (e *DeactivatedEvent) SetBaseEvent(base *eventstore.BaseEvent) {
	e.BaseEvent = base
}

func NewDeactivatedEvent(
	ctx context.Context,
	aggregate *eventstore.Aggregate,
) *DeactivatedEvent {
	return &DeactivatedEvent{
		BaseEvent: eventstore.NewBaseEventForPush(
			ctx,
			aggregate,
			DeactivatedEventType,
		),
	}
}

type RemovedEvent struct {
	*eventstore.BaseEvent `json:"-"`
}

func (e *RemovedEvent) Payload() interface{} {
	return e
}

func (e *RemovedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return []*eventstore.UniqueConstraint{
		eventstore.NewRemoveUniqueConstraint(UniqueWebKeyType, e.Agg.ID),
	}
}

func (e *RemovedEvent) SetBaseEvent(base *eventstore.BaseEvent) {
	e.BaseEvent = base
}

func NewRemovedEvent(
	ctx context.Context,
	aggregate *eventstore.Aggregate,
) *RemovedEvent {
	return &RemovedEvent{
		BaseEvent: eventstore.NewBaseEventForPush(
			ctx,
			aggregate,
			RemovedEventType,
		),
	}
}
