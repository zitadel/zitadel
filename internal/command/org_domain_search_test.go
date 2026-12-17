package command

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/feature"
)

type fakeSearcher struct {
	results    []*eventstore.SearchResult
	conditions [][]map[eventstore.FieldType]any
}

func (f *fakeSearcher) Search(_ context.Context, conditions ...map[eventstore.FieldType]any) ([]*eventstore.SearchResult, error) {
	f.conditions = append(f.conditions, conditions)
	return f.results, nil
}

func (f *fakeSearcher) FillFields(context.Context, ...eventstore.FillFieldsEvent) error { return nil }

type jsonValue struct{ raw string }

func (v jsonValue) Unmarshal(ptr any) error { return json.Unmarshal([]byte(v.raw), ptr) }

func domainResult(orgID string, verified bool) *eventstore.SearchResult {
	raw := "false"
	if verified {
		raw = "true"
	}
	return &eventstore.SearchResult{
		Aggregate: eventstore.Aggregate{ID: orgID},
		Value:     jsonValue{raw: raw},
	}
}

func TestCommands_searchOrgDomainVerifiedByDomain_improvedPerformance(t *testing.T) {
	ctx := authz.WithFeatures(context.Background(), feature.Features{
		ImprovedPerformance: []feature.ImprovedPerformanceType{feature.ImprovedPerformanceTypeOrgDomainVerified},
	})
	tests := []struct {
		name          string
		domain        string
		results       []*eventstore.SearchResult
		want          *OrgDomainVerified
		wantObjectIDs []string
	}{
		{
			name:          "verified result before unverified wins",
			domain:        "example.com",
			results:       []*eventstore.SearchResult{domainResult("org1", true), domainResult("org2", false)},
			want:          &OrgDomainVerified{OrgID: "org1", Verified: true},
			wantObjectIDs: []string{"example.com"},
		},
		{
			name:          "verified result after unverified wins",
			domain:        "example.com",
			results:       []*eventstore.SearchResult{domainResult("org2", false), domainResult("org1", true)},
			want:          &OrgDomainVerified{OrgID: "org1", Verified: true},
			wantObjectIDs: []string{"example.com"},
		},
		{
			name:          "only unverified results",
			domain:        "example.com",
			results:       []*eventstore.SearchResult{domainResult("org2", false)},
			want:          &OrgDomainVerified{OrgID: "org2", Verified: false},
			wantObjectIDs: []string{"example.com"},
		},
		{
			name:          "mixed case input searches lowercase and as typed",
			domain:        "EXAMPLE.COM",
			results:       []*eventstore.SearchResult{domainResult("org1", true)},
			want:          &OrgDomainVerified{OrgID: "org1", Verified: true},
			wantObjectIDs: []string{"example.com", "EXAMPLE.COM"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			searcher := &fakeSearcher{results: tt.results}
			c := &Commands{eventstore: eventstore.NewEventstore(&eventstore.Config{Searcher: searcher})}

			got, err := c.searchOrgDomainVerifiedByDomain(ctx, tt.domain)
			require.NoError(t, err)
			assert.Equal(t, tt.want, got)

			require.Len(t, searcher.conditions, 1)
			var ids []string
			for _, cond := range searcher.conditions[0] {
				ids = append(ids, cond[eventstore.FieldTypeObjectID].(string))
			}
			assert.Equal(t, tt.wantObjectIDs, ids)
		})
	}
}
