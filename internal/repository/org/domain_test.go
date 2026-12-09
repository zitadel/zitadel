package org

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/eventstore"
)

func TestDomainEventsSearchObjectLowercase(t *testing.T) {
	agg := &NewAggregate("org1").Aggregate
	tests := []struct {
		name   string
		fields []*eventstore.FieldOperation
	}{
		{"added", NewDomainAddedEvent(context.Background(), agg, "Example.COM").Fields()},
		{"verified", NewDomainVerifiedEvent(context.Background(), agg, "Example.COM").Fields()},
		{"removed", NewDomainRemovedEvent(context.Background(), agg, "Example.COM", true).Fields()},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.NotEmpty(t, tt.fields)
			for _, f := range tt.fields {
				assert.Equal(t, "example.com", f.Set.Object.ID)
			}
		})
	}
}
