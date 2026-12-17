package metadata

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestResolveScimBulkIDIfNeeded(t *testing.T) {
	ctx := SetScimContextData(context.Background(), NewScimContextData())
	SetScimBulkIDMapping(ctx, "qwerty", "id1")
	SetScimBulkIDMapping(ctx, "UserA", "id2")

	tests := []struct {
		name       string
		resourceID string
		want       string
		wantErr    bool
	}{
		{name: "no bulk id", resourceID: "123", want: "123"},
		{name: "lowercase bulk id", resourceID: "bulkId:qwerty", want: "id1"},
		{name: "prefix is case-insensitive", resourceID: "BULKID:qwerty", want: "id1"},
		{name: "bulk id keeps its case", resourceID: "bulkId:UserA", want: "id2"},
		{name: "bulk id is case-sensitive", resourceID: "bulkId:usera", wantErr: true},
		{name: "unknown bulk id", resourceID: "bulkId:unknown", wantErr: true},
		{name: "shorter than the prefix", resourceID: "bulk", want: "bulk"},
		// U+212A KELVIN SIGN lowercases to an ASCII k, but is not part of the prefix
		{name: "unicode case folding is not a prefix", resourceID: "bul\u212aId:qwerty", want: "bul\u212aId:qwerty"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ResolveScimBulkIDIfNeeded(ctx, tt.resourceID)
			if tt.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}
