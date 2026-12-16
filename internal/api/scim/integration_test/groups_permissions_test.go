//go:build integration

package integration_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/scim/schemas"
	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/internal/integration/scim"
)

// TestGroups_permissions covers the permissions of the SCIM /Groups endpoints:
// reads require group.read, writes group.create, group.write or group.delete.
// ORG_USER_MANAGER can read groups, but not provision them.
func TestGroups_permissions(t *testing.T) {
	orgID := Instance.DefaultOrg.GetId()
	groupName := integration.GroupName()
	groupID := createScimGroup(t, orgID, groupName)
	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ttt *assert.CollectT) {
		_, err := Instance.Client.SCIM.Groups.Get(CTX, orgID, groupID)
		require.NoError(ttt, err)
	}, retryDuration, tick, "timeout waiting for the group")

	_, userManagerPAT, err := Instance.CreateMachineUserPATWithMembership(CTX, "ORG_USER_MANAGER")
	require.NoError(t, err)
	userManagerCtx := integration.WithAuthorizationToken(CTX, userManagerPAT)
	noPermissionCtx := Instance.WithAuthorizationToken(CTX, integration.UserTypeNoPermission)

	groupJSON := func() []byte {
		return []byte(fmt.Sprintf(`{
			"schemas": ["urn:ietf:params:scim:schemas:core:2.0:Group"],
			"displayName": %q
		}`, integration.GroupName()))
	}
	patchJSON := []byte(fmt.Sprintf(`{
		"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
		"Operations": [{"op": "replace", "path": "displayName", "value": %q}]
	}`, integration.GroupName()))

	operations := []struct {
		name string
		read bool
		call func(ctx context.Context) error
	}{
		{name: "list", read: true, call: func(ctx context.Context) error {
			_, err := Instance.Client.SCIM.Groups.List(ctx, orgID, &scim.ListRequest{})
			return err
		}},
		{name: "search", read: true, call: func(ctx context.Context) error {
			_, err := Instance.Client.SCIM.Groups.List(ctx, orgID, &scim.ListRequest{Schemas: []schemas.ScimSchemaType{schemas.IdSearchRequest}, SendAsPost: true})
			return err
		}},
		{name: "get", read: true, call: func(ctx context.Context) error {
			_, err := Instance.Client.SCIM.Groups.Get(ctx, orgID, groupID)
			return err
		}},
		{name: "create", call: func(ctx context.Context) error {
			_, err := Instance.Client.SCIM.Groups.Create(ctx, orgID, groupJSON())
			return err
		}},
		{name: "replace", call: func(ctx context.Context) error {
			_, err := Instance.Client.SCIM.Groups.Replace(ctx, orgID, groupID, groupJSON())
			return err
		}},
		{name: "patch", call: func(ctx context.Context) error {
			return Instance.Client.SCIM.Groups.Update(ctx, orgID, groupID, patchJSON)
		}},
		{name: "delete", call: func(ctx context.Context) error {
			return Instance.Client.SCIM.Groups.Delete(ctx, orgID, groupID)
		}},
	}
	for _, op := range operations {
		t.Run(op.name+" not authenticated", func(t *testing.T) {
			scim.RequireScimError(t, http.StatusUnauthorized, op.call(context.Background()))
		})
		t.Run(op.name+" without membership", func(t *testing.T) {
			scim.RequireScimError(t, http.StatusNotFound, op.call(noPermissionCtx))
		})
		t.Run(op.name+" as ORG_USER_MANAGER", func(t *testing.T) {
			err := op.call(userManagerCtx)
			if op.read {
				require.NoError(t, err)
				return
			}
			scim.RequireScimError(t, http.StatusForbidden, err)
		})
	}

	// /Bulk only requires authentication, the permissions of each operation are checked by the commands
	t.Run("bulk as ORG_USER_MANAGER", func(t *testing.T) {
		readOnlyPatchJSON := []byte(`{
			"schemas": ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
			"Operations": [{"op": "replace", "path": "id", "value": "ignored"}]
		}`)
		body, err := json.Marshal(&scim.BulkRequest{
			Schemas: []schemas.ScimSchemaType{schemas.IdBulkRequest},
			Operations: []*scim.BulkRequestOperation{
				{Method: http.MethodPost, BulkID: "group", Path: "/Groups", Data: groupJSON()},
				{Method: http.MethodPut, Path: "/Groups/" + groupID, Data: groupJSON()},
				{Method: http.MethodPatch, Path: "/Groups/" + groupID, Data: patchJSON},
				// an unknown group cannot be told apart from an existing one
				{Method: http.MethodPatch, Path: "/Groups/unknown", Data: patchJSON},
				// a patch of read-only attributes changes nothing, but requires the permission to update the group
				{Method: http.MethodPatch, Path: "/Groups/" + groupID, Data: readOnlyPatchJSON},
				{Method: http.MethodDelete, Path: "/Groups/" + groupID},
			},
		})
		require.NoError(t, err)
		resp, err := Instance.Client.SCIM.Bulk(userManagerCtx, orgID, body)
		require.NoError(t, err)
		require.Len(t, resp.Operations, 6)
		for i, op := range resp.Operations {
			assert.Equalf(t, strconv.Itoa(http.StatusForbidden), op.Status, "operation %d: %s", i, op.Method)
		}
	})

	// the denied writes did not change the group
	group, err := Instance.Client.SCIM.Groups.Get(CTX, orgID, groupID)
	require.NoError(t, err)
	assert.Equal(t, groupName, group.DisplayName)
}
