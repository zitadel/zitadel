package command

import (
	"context"
	"strings"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/v2/system"
	"github.com/zitadel/zitadel/internal/zerrors"
)

type InstancePurgeState int32

const (
	InstancePurgeStateUnspecified InstancePurgeState = iota
	InstancePurgeStateRequested
	InstancePurgeStatePurged
)

// PurgeInstance requests the irreversible erasure of all data of an instance.
// If the instance is not removed yet, it is removed first.
// The actual deletion is done asynchronously by the instance purge worker
// (see package instancepurge) once all handlers have processed the removal.
// Calling PurgeInstance for an instance whose purge was already requested or done is a no-op.
func (c *Commands) PurgeInstance(ctx context.Context, id string) (*domain.ObjectDetails, error) {
	instanceID := strings.TrimSpace(id)
	if instanceID == "" || len(instanceID) > 200 {
		return nil, zerrors.ThrowInvalidArgument(nil, "COMMA-Pu7gZe", "Errors.Invalid.Argument")
	}

	purgeWriteModel := NewInstancePurgeWriteModel(instanceID)
	if err := c.eventstore.FilterToQueryReducer(ctx, purgeWriteModel); err != nil {
		return nil, err
	}
	if purgeWriteModel.State != InstancePurgeStateUnspecified {
		return writeModelToObjectDetails(&purgeWriteModel.WriteModel), nil
	}

	instanceWriteModel, err := c.getInstanceWriteModelByID(ctx, instanceID)
	if err != nil {
		return nil, err
	}
	switch instanceWriteModel.State {
	case domain.InstanceStateUnspecified:
		return nil, zerrors.ThrowNotFound(nil, "COMMA-Pu8hYt", "Errors.Instance.NotFound")
	case domain.InstanceStateActive:
		if _, err := c.RemoveInstance(ctx, instanceID, true); err != nil {
			return nil, err
		}
	case domain.InstanceStateRemoved:
		// already removed, only the purge needs to be requested
	}

	systemCtx := system.PushContext(ctx)
	return c.pushAppendAndReduceDetails(systemCtx, purgeWriteModel,
		system.NewInstancePurgeRequestedEvent(systemCtx, instanceID),
	)
}

// InstancePurgeWriteModel reduces the system-level purge events of a single instance.
type InstancePurgeWriteModel struct {
	eventstore.WriteModel

	State InstancePurgeState
}

func NewInstancePurgeWriteModel(instanceID string) *InstancePurgeWriteModel {
	return &InstancePurgeWriteModel{
		WriteModel: eventstore.WriteModel{
			AggregateID:   instanceID,
			ResourceOwner: system.AggregateOwner,
		},
	}
}

func (wm *InstancePurgeWriteModel) Reduce() error {
	for _, event := range wm.Events {
		switch event.(type) {
		case *system.InstancePurgeRequestedEvent:
			if wm.State == InstancePurgeStateUnspecified {
				wm.State = InstancePurgeStateRequested
			}
		case *system.InstancePurgedEvent:
			wm.State = InstancePurgeStatePurged
		}
	}
	return wm.WriteModel.Reduce()
}

func (wm *InstancePurgeWriteModel) Query() *eventstore.SearchQueryBuilder {
	return eventstore.NewSearchQueryBuilder(eventstore.ColumnsEvent).
		InstanceID(system.AggregateInstance).
		AddQuery().
		AggregateTypes(system.AggregateType).
		AggregateIDs(wm.AggregateID).
		EventTypes(
			system.InstancePurgeRequestedType,
			system.InstancePurgedType,
		).
		Builder()
}

func (wm *InstancePurgeWriteModel) GetWriteModel() *eventstore.WriteModel {
	return &wm.WriteModel
}
