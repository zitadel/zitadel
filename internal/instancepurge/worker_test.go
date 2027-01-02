package instancepurge

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/v2/system"
)

func Test_pendingPurges_instanceIDs(t *testing.T) {
	requested := func(id string) eventstore.Event {
		e := system.NewInstancePurgeRequestedEvent(context.Background(), id)
		return e
	}
	purged := func(id string) eventstore.Event {
		e := system.NewInstancePurgedEvent(context.Background(), id)
		return e
	}

	tests := []struct {
		name   string
		events []eventstore.Event
		want   []string
	}{
		{
			name: "no events",
			want: []string{},
		},
		{
			name:   "requested purges are pending",
			events: []eventstore.Event{requested("a"), requested("b")},
			want:   []string{"a", "b"},
		},
		{
			name:   "purged instances are not pending",
			events: []eventstore.Event{requested("a"), requested("b"), purged("a")},
			want:   []string{"b"},
		},
		{
			name:   "duplicate requests are returned once",
			events: []eventstore.Event{requested("a"), requested("a")},
			want:   []string{"a"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			p := new(pendingPurges)
			p.AppendEvents(tt.events...)
			assert.Equal(t, tt.want, p.instanceIDs())
		})
	}
}
