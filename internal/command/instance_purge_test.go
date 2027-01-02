package command

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/cache/connector/noop"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/repository/instance"
	"github.com/zitadel/zitadel/internal/repository/milestone"
	"github.com/zitadel/zitadel/internal/v2/system"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestCommands_PurgeInstance(t *testing.T) {
	instanceAdded := func() eventstore.Event {
		return eventFromEventPusherWithInstanceID("INSTANCE",
			instance.NewInstanceAddedEvent(context.Background(),
				&instance.NewAggregate("INSTANCE").Aggregate,
				"INSTANCE",
			),
		)
	}
	instanceRemoved := func() eventstore.Event {
		return eventFromEventPusherWithInstanceID("INSTANCE",
			instance.NewInstanceRemovedEvent(context.Background(),
				&instance.NewAggregate("INSTANCE").Aggregate,
				"INSTANCE",
				nil,
			),
		)
	}

	type args struct {
		instanceID string
	}
	tests := []struct {
		name       string
		eventstore func(t *testing.T) *eventstore.Eventstore
		args       args
		want       *domain.ObjectDetails
		wantErr    func(error) bool
	}{
		{
			name:       "empty id, invalid argument error",
			eventstore: func(t *testing.T) *eventstore.Eventstore { return &eventstore.Eventstore{} },
			args:       args{instanceID: " "},
			wantErr:    zerrors.IsErrorInvalidArgument,
		},
		{
			name: "instance never existed, not found error",
			eventstore: expectEventstore(
				expectFilter(), // purge
				expectFilter(), // instance
			),
			args:    args{instanceID: "INSTANCE"},
			wantErr: zerrors.IsNotFound,
		},
		{
			name: "purge already requested, no-op",
			eventstore: expectEventstore(
				expectFilter(
					eventFromEventPusher(system.NewInstancePurgeRequestedEvent(context.Background(), "INSTANCE")),
				),
			),
			args: args{instanceID: "INSTANCE"},
			want: &domain.ObjectDetails{ResourceOwner: system.AggregateOwner, ID: "INSTANCE"},
		},
		{
			name: "instance already purged, no-op",
			eventstore: expectEventstore(
				expectFilter(
					eventFromEventPusher(system.NewInstancePurgeRequestedEvent(context.Background(), "INSTANCE")),
					eventFromEventPusher(system.NewInstancePurgedEvent(context.Background(), "INSTANCE")),
				),
			),
			args: args{instanceID: "INSTANCE"},
			want: &domain.ObjectDetails{ResourceOwner: system.AggregateOwner, ID: "INSTANCE"},
		},
		{
			name: "instance removed, purge requested",
			eventstore: expectEventstore(
				expectFilter(), // purge
				expectFilter(instanceAdded(), instanceRemoved()),
				expectPush(
					system.NewInstancePurgeRequestedEvent(context.Background(), "INSTANCE"),
				),
			),
			args: args{instanceID: "INSTANCE"},
			want: &domain.ObjectDetails{ResourceOwner: system.AggregateOwner, ID: "INSTANCE"},
		},
		{
			name: "instance active, removed and purge requested",
			eventstore: expectEventstore(
				expectFilter(), // purge
				expectFilter(instanceAdded()),
				expectFilter(instanceAdded()), // RemoveInstance
				expectPush(
					instance.NewInstanceRemovedEvent(context.Background(),
						&instance.NewAggregate("INSTANCE").Aggregate,
						"INSTANCE",
						nil,
					),
					milestone.NewReachedEvent(context.Background(),
						milestone.NewInstanceAggregate("INSTANCE"),
						milestone.InstanceDeleted,
					),
				),
				expectPush(
					system.NewInstancePurgeRequestedEvent(context.Background(), "INSTANCE"),
				),
			),
			args: args{instanceID: "INSTANCE"},
			want: &domain.ObjectDetails{ResourceOwner: system.AggregateOwner, ID: "INSTANCE"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := &Commands{
				eventstore: tt.eventstore(t),
				caches: &Caches{
					milestones: noop.NewCache[milestoneIndex, string, *MilestonesReached](),
				},
			}
			got, err := c.PurgeInstance(authz.WithInstanceID(context.Background(), ""), tt.args.instanceID)
			if tt.wantErr != nil {
				assert.True(t, tt.wantErr(err), "got wrong err: %v", err)
				return
			}
			assert.NoError(t, err)
			assertObjectDetails(t, tt.want, got)
		})
	}
}
