package mirror

import (
	"slices"
	"testing"
)

func TestInstanceClause(t *testing.T) {
	originalIDs, originalSystem := instanceIDs, isSystem
	t.Cleanup(func() {
		instanceIDs, isSystem = originalIDs, originalSystem
	})

	t.Run("repeated calls retain instance IDs", func(t *testing.T) {
		isSystem = false
		instanceIDs = []string{"123456789012345678", "987654321098765432"}
		wantIDs := slices.Clone(instanceIDs)
		want := "WHERE instance_id IN ('123456789012345678', '987654321098765432')"
		for range 3 {
			if got := instanceClause(); got != want {
				t.Errorf("instanceClause() = %q, want %q", got, want)
			}
		}
		if !slices.Equal(instanceIDs, wantIDs) {
			t.Errorf("instanceIDs = %v, want unchanged %v", instanceIDs, wantIDs)
		}
	})

	t.Run("system mirror is unchanged", func(t *testing.T) {
		isSystem = true
		if got := instanceClause(); got != "WHERE instance_id <> ''" {
			t.Errorf("instanceClause() = %q, want system clause", got)
		}
	})
}
