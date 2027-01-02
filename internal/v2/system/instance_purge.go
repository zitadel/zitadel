package system

import (
	"context"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/eventstore"
)

// PushContext returns a context to push the instance purge events with.
// The eventstore replaces an empty instance ID of an aggregate with the instance of the context,
// so pushing with a request context would store the event on that instance instead of the system level,
// where it is neither found by the purge worker nor kept as tombstone.
func PushContext(ctx context.Context) context.Context {
	return authz.WithInstanceID(ctx, AggregateInstance)
}

// The instance purge events are stored on a system-level aggregate
// (instance_id = ''), with the ID of the purged instance as aggregate ID.
// This way they are not removed by the purge itself and remain as a minimal
// tombstone that documents that and when an instance was erased.

func init() {
	eventstore.RegisterFilterEventMapper(AggregateType, InstancePurgeRequestedType, eventstore.GenericEventMapper[InstancePurgeRequestedEvent])
	eventstore.RegisterFilterEventMapper(AggregateType, InstancePurgedType, eventstore.GenericEventMapper[InstancePurgedEvent])
}

const (
	InstancePurgeRequestedType = EventTypePrefix + "instance.purge.requested"
	InstancePurgedType         = EventTypePrefix + "instance.purged"

	instancePurgeAggregateVersion = "v1"
)

// NewInstancePurgeAggregate returns the system-level aggregate used to track the purge of an instance.
func NewInstancePurgeAggregate(instanceID string) *eventstore.Aggregate {
	return &eventstore.Aggregate{
		ID:            instanceID,
		Type:          AggregateType,
		ResourceOwner: AggregateOwner,
		InstanceID:    AggregateInstance,
		Version:       instancePurgeAggregateVersion,
	}
}

// InstancePurgeRequestedEvent marks a removed instance to be purged by the instance purge worker.
type InstancePurgeRequestedEvent struct {
	eventstore.BaseEvent `json:"-"`

	InstanceID string `json:"instanceId"`
}

func (e *InstancePurgeRequestedEvent) SetBaseEvent(b *eventstore.BaseEvent) {
	e.BaseEvent = *b
}

func (e *InstancePurgeRequestedEvent) Payload() interface{} {
	return e
}

func (e *InstancePurgeRequestedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return nil
}

func NewInstancePurgeRequestedEvent(ctx context.Context, instanceID string) *InstancePurgeRequestedEvent {
	return &InstancePurgeRequestedEvent{
		BaseEvent: *eventstore.NewBaseEventForPush(
			ctx,
			NewInstancePurgeAggregate(instanceID),
			InstancePurgeRequestedType,
		),
		InstanceID: instanceID,
	}
}

// InstancePurgedEvent is the tombstone of a purged instance.
// It intentionally only contains the instance ID, the purge date is the creation date of the event.
type InstancePurgedEvent struct {
	eventstore.BaseEvent `json:"-"`

	InstanceID string `json:"instanceId"`
}

func (e *InstancePurgedEvent) SetBaseEvent(b *eventstore.BaseEvent) {
	e.BaseEvent = *b
}

func (e *InstancePurgedEvent) Payload() interface{} {
	return e
}

func (e *InstancePurgedEvent) UniqueConstraints() []*eventstore.UniqueConstraint {
	return nil
}

func NewInstancePurgedEvent(ctx context.Context, instanceID string) *InstancePurgedEvent {
	return &InstancePurgedEvent{
		BaseEvent: *eventstore.NewBaseEventForPush(
			ctx,
			NewInstancePurgeAggregate(instanceID),
			InstancePurgedType,
		),
		InstanceID: instanceID,
	}
}
