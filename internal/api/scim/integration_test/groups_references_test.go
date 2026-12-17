//go:build integration

package integration_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/muhlemmer/gu"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/scim/schemas"
	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/internal/integration/scim"
)

// TestGroups_bulkMemberReferences covers RFC 7644, section 3.7.2:
// a group created in a bulk request references a user created by a previous operation of the same request.
func TestGroups_bulkMemberReferences(t *testing.T) {
	orgID := Instance.DefaultOrg.GetId()
	// bulk IDs are matched case-sensitively, only the "bulkId:" prefix is case-insensitive
	const userBulkID = "NewUser"
	userName := integration.Username()

	userData, err := json.Marshal(map[string]any{
		"schemas":  []string{"urn:ietf:params:scim:schemas:core:2.0:User"},
		"userName": userName,
		"name":     map[string]string{"givenName": "Bulk", "familyName": "Member"},
		"emails":   []map[string]any{{"value": integration.Email(), "primary": true}},
	})
	require.NoError(t, err)
	groupData, err := json.Marshal(map[string]any{
		"schemas":     []string{"urn:ietf:params:scim:schemas:core:2.0:Group"},
		"displayName": integration.GroupName(),
		"members":     []map[string]string{{"type": "User", "value": "bulkId:" + userBulkID}},
	})
	require.NoError(t, err)
	body, err := json.Marshal(&scim.BulkRequest{
		Schemas: []schemas.ScimSchemaType{schemas.IdBulkRequest},
		Operations: []*scim.BulkRequestOperation{
			{Method: http.MethodPost, BulkID: userBulkID, Path: "/Users", Data: userData},
			{Method: http.MethodPost, BulkID: "group", Path: "/Groups", Data: groupData},
		},
	})
	require.NoError(t, err)

	resp, err := Instance.Client.SCIM.Bulk(CTX, orgID, body)
	require.NoError(t, err)
	ids := requireBulkLocations(t, resp, 2)
	userID, groupID := ids[0], ids[1]

	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	requireGroupMembers(t, orgID, groupID, []string{userID}, retryDuration, tick)

	// bulk references resolve in the member values of a patch and in member filters of a patch path:
	// the first new user is added and removed again, the second one stays.
	// The expected members differ from all intermediate states, so the check cannot pass on a stale projection.
	body, err = json.Marshal(&scim.BulkRequest{
		Schemas: []schemas.ScimSchemaType{schemas.IdBulkRequest},
		Operations: []*scim.BulkRequestOperation{
			{Method: http.MethodPost, BulkID: userBulkID, Path: "/Users", Data: mustReplaceUserName(t, userData, integration.Username())},
			{Method: http.MethodPost, BulkID: "Other", Path: "/Users", Data: mustReplaceUserName(t, userData, integration.Username())},
			{Method: http.MethodPatch, Path: "/Groups/" + groupID, Data: []byte(fmt.Sprintf(`{
				"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
				"Operations": [{"op": "add", "path": "members", "value": [{"value": "bulkId:%s"}, {"value": "BULKID:Other"}]}]
			}`, userBulkID))},
			{Method: http.MethodPatch, Path: "/Groups/" + groupID, Data: []byte(fmt.Sprintf(`{
				"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
				"Operations": [{"op": "remove", "path": "members[value eq \"bulkId:%s\"]"}]
			}`, userBulkID))},
		},
	})
	require.NoError(t, err)
	resp, err = Instance.Client.SCIM.Bulk(CTX, orgID, body)
	require.NoError(t, err)
	otherID := requireBulkLocations(t, resp, 4)[1]
	requireGroupMembers(t, orgID, groupID, []string{userID, otherID}, retryDuration, tick)

	// bulk references resolve in the members of a replaced group
	body, err = json.Marshal(&scim.BulkRequest{
		Schemas: []schemas.ScimSchemaType{schemas.IdBulkRequest},
		Operations: []*scim.BulkRequestOperation{
			{Method: http.MethodPost, BulkID: "Replacement", Path: "/Users", Data: mustReplaceUserName(t, userData, integration.Username())},
			{Method: http.MethodPut, Path: "/Groups/" + groupID, Data: []byte(fmt.Sprintf(`{
				"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
				"displayName": %q,
				"members": [{"value": "bulkId:Replacement"}]
			}`, integration.GroupName()))},
		},
	})
	require.NoError(t, err)
	resp, err = Instance.Client.SCIM.Bulk(CTX, orgID, body)
	require.NoError(t, err)
	replacementID := requireBulkLocations(t, resp, 2)[0]
	requireGroupMembers(t, orgID, groupID, []string{replacementID}, retryDuration, tick)
}

// requireBulkLocations requires all operations of a bulk response to be successful and returns the IDs of their locations.
func requireBulkLocations(t *testing.T, resp *scim.BulkResponse, operations int) []string {
	require.Len(t, resp.Operations, operations)
	ids := make([]string, len(resp.Operations))
	for i, op := range resp.Operations {
		require.Nilf(t, op.Response, "operation %s %s failed", op.Method, op.BulkID)
		require.Containsf(t, []string{"200", "201", "204"}, op.Status, "operation %s %s", op.Method, op.BulkID)
		require.NotEmpty(t, op.Location)
		ids[i] = path.Base(op.Location)
	}
	return ids
}

func requireGroupMembers(t *testing.T, orgID, groupID string, userIDs []string, retryDuration, tick time.Duration) {
	require.EventuallyWithT(t, func(ttt *assert.CollectT) {
		group, err := Instance.Client.SCIM.Groups.Get(CTX, orgID, groupID)
		require.NoError(ttt, err)
		memberIDs := make([]string, len(group.Members))
		for i, member := range group.Members {
			memberIDs[i] = member.Value
		}
		assert.ElementsMatch(ttt, userIDs, memberIDs)
	}, retryDuration, tick, "timeout waiting for the group members %v", userIDs)
}

func TestGroups_bulkUnknownMemberReference(t *testing.T) {
	orgID := Instance.DefaultOrg.GetId()
	body, err := json.Marshal(&scim.BulkRequest{
		Schemas: []schemas.ScimSchemaType{schemas.IdBulkRequest},
		Operations: []*scim.BulkRequestOperation{{
			Method: http.MethodPost, BulkID: "group", Path: "/Groups",
			Data: []byte(fmt.Sprintf(`{
				"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
				"displayName": %q,
				"members": [{"value": "bulkId:unknown"}]
			}`, integration.GroupName())),
		}},
	})
	require.NoError(t, err)
	resp, err := Instance.Client.SCIM.Bulk(CTX, orgID, body)
	require.NoError(t, err)
	require.Len(t, resp.Operations, 1)
	require.NotNil(t, resp.Operations[0].Response)
	assert.Equal(t, strconv.Itoa(http.StatusBadRequest), resp.Operations[0].Status)
	assert.Equal(t, "invalidValue", resp.Operations[0].Response.ScimType)
}

// TestGroups_filterByMember covers the membership lookups of SCIM clients:
// members.value eq "id" and the value path form members[value eq "id"].
func TestGroups_filterByMember(t *testing.T) {
	orgID := Instance.DefaultOrg.GetId()
	user := Instance.CreateHumanUserVerified(CTX, orgID, integration.Email(), integration.Phone())

	withMember, err := Instance.Client.SCIM.Groups.Create(CTX, orgID, []byte(fmt.Sprintf(`{
		"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
		"displayName": %q,
		"members": [{"value": %q, "display": "set by the client"}]
	}`, integration.GroupName(), user.GetUserId())))
	require.NoError(t, err)
	// the response contains the members as stored, the read-only display is not echoed
	require.Len(t, withMember.Members, 1)
	assert.Equal(t, user.GetUserId(), withMember.Members[0].Value)
	assert.Equal(t, "User", withMember.Members[0].Type)
	assert.Empty(t, withMember.Members[0].Display)
	assert.True(t, strings.HasSuffix(withMember.Members[0].Ref, "/Users/"+user.GetUserId()), withMember.Members[0].Ref)
	// the same applies to a replaced group, duplicate members are stored once
	replaced, err := Instance.Client.SCIM.Groups.Replace(CTX, orgID, withMember.ID, []byte(fmt.Sprintf(`{
		"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
		"displayName": %q,
		"members": [{"value": %q, "display": "set by the client"}, {"value": %q}]
	}`, integration.GroupName(), user.GetUserId(), user.GetUserId())))
	require.NoError(t, err)
	require.Len(t, replaced.Members, 1)
	assert.Equal(t, user.GetUserId(), replaced.Members[0].Value)
	assert.Equal(t, "User", replaced.Members[0].Type)
	assert.Empty(t, replaced.Members[0].Display)
	assert.True(t, strings.HasSuffix(replaced.Members[0].Ref, "/Users/"+user.GetUserId()), replaced.Members[0].Ref)
	_, err = Instance.Client.SCIM.Groups.Create(CTX, orgID, []byte(fmt.Sprintf(`{
		"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
		"displayName": %q
	}`, integration.GroupName())))
	require.NoError(t, err)

	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	for _, filter := range []string{
		fmt.Sprintf(`members.value eq %q`, user.GetUserId()),
		fmt.Sprintf(`members[value eq %q]`, user.GetUserId()),
	} {
		t.Run(filter, func(t *testing.T) {
			require.EventuallyWithT(t, func(ttt *assert.CollectT) {
				list, err := Instance.Client.SCIM.Groups.List(CTX, orgID, &scim.ListRequest{Filter: &filter})
				require.NoError(ttt, err)
				require.Len(ttt, list.Resources, 1)
				assert.Equal(ttt, withMember.ID, list.Resources[0].ID)
			}, retryDuration, tick, "timeout waiting for groups filtered by member")
		})
	}

	// a count of 0 returns only the total number of results (RFC 7644, section 3.4.2.4)
	memberFilter := fmt.Sprintf(`members.value eq %q`, user.GetUserId())
	list, err := Instance.Client.SCIM.Groups.List(CTX, orgID, &scim.ListRequest{Filter: &memberFilter, Count: gu.Ptr(0)})
	require.NoError(t, err)
	assert.Equal(t, 1, list.TotalResults)
	assert.Equal(t, 0, list.ItemsPerPage)
	assert.Empty(t, list.Resources)
	// the total counts all groups, not only the first one
	require.EventuallyWithT(t, func(ttt *assert.CollectT) {
		list, err := Instance.Client.SCIM.Groups.List(CTX, orgID, &scim.ListRequest{Count: gu.Ptr(0)})
		require.NoError(ttt, err)
		assert.GreaterOrEqual(ttt, list.TotalResults, 2)
		assert.Empty(ttt, list.Resources)
	}, retryDuration, tick, "timeout waiting for the total of all groups")
	// without matches, the total is 0
	noMatchFilter := `members.value eq "unknown-user"`
	list, err = Instance.Client.SCIM.Groups.List(CTX, orgID, &scim.ListRequest{Filter: &noMatchFilter, Count: gu.Ptr(0)})
	require.NoError(t, err)
	assert.Equal(t, 0, list.TotalResults)
	assert.Empty(t, list.Resources)

	// only equality with a user ID is supported
	for _, unsupported := range []string{
		fmt.Sprintf(`members.value co %q`, user.GetUserId()),
		`members.value eq null`,
		`externalId eq null`,
	} {
		_, err = Instance.Client.SCIM.Groups.List(CTX, orgID, &scim.ListRequest{Filter: &unsupported})
		scimErr := scim.RequireScimError(t, http.StatusBadRequest, err)
		assert.Equal(t, "invalidFilter", scimErr.Error.ScimType, unsupported)
	}
}

func mustReplaceUserName(t *testing.T, userData []byte, userName string) []byte {
	var user map[string]any
	require.NoError(t, json.Unmarshal(userData, &user))
	user["userName"] = userName
	user["emails"] = []map[string]any{{"value": integration.Email(), "primary": true}}
	data, err := json.Marshal(user)
	require.NoError(t, err)
	return data
}
