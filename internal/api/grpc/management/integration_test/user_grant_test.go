//go:build integration

package management_test

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/zitadel/zitadel/internal/integration"
	feature "github.com/zitadel/zitadel/pkg/grpc/feature/v2"
	mgmt_pb "github.com/zitadel/zitadel/pkg/grpc/management"
)

// PoC for GHSA-v859-c572-qh5p
//
// Updating a project grant to drop roles cascades into the user grants of that
// grant via removeRoleFromUserGrant (internal/command/user_grant.go), which
// removes the dropped roles in a single call. Because that loop mutates the
// slice while iterating forward, two *adjacent* removed roles cause the second to be
// skipped: the user keeps authorisation that should have been revoked.
//
// Here a user grant holds ["admin","viewer","editor"]; the project grant is
// updated to keep only ["editor"], so "admin" and "viewer" should both be
// stripped. The test asserts the CORRECT result (["editor"]); against faulty
// implementations the grant ends up ["viewer","editor"], so it fails.
func TestServer_UpdateProjectGrant_cascadeRoleRemovalSkipsAdjacent(t *testing.T) {
	const (
		roleAdmin  = "admin"
		roleViewer = "viewer"
		roleEditor = "editor"
	)

	// Org that the project will be granted to.
	grantedOrg := Instance.CreateOrganization(IAMOwnerCTX, integration.OrganizationName(), integration.Email())
	grantedOrgID := grantedOrg.GetOrganizationId()
	grantedOrgCTX := integration.SetOrgID(IAMOwnerCTX, grantedOrgID)

	// Project (owned by the default org) with three roles, in order.
	projectResp, err := Client.AddProject(OrgCTX, &mgmt_pb.AddProjectRequest{
		Name: integration.ProjectName(),
	})
	require.NoError(t, err)
	projectID := projectResp.GetId()

	for _, role := range []string{roleAdmin, roleViewer, roleEditor} {
		_, err = Client.AddProjectRole(OrgCTX, &mgmt_pb.AddProjectRoleRequest{
			ProjectId:   projectID,
			RoleKey:     role,
			DisplayName: role,
		})
		require.NoError(t, err)
	}

	// Grant the project (with all three roles) to the granted org.
	grantResp, err := Client.AddProjectGrant(OrgCTX, &mgmt_pb.AddProjectGrantRequest{
		ProjectId:    projectID,
		GrantedOrgId: grantedOrgID,
		RoleKeys:     []string{roleAdmin, roleViewer, roleEditor},
	})
	require.NoError(t, err)
	grantID := grantResp.GetGrantId()

	// A user in the granted org, holding all three roles on the project grant.
	userResp := Instance.CreateHumanUserVerified(IAMOwnerCTX, grantedOrgID, integration.Email(), "+41791234567")
	userID := userResp.GetUserId()

	userGrantResp, err := Client.AddUserGrant(grantedOrgCTX, &mgmt_pb.AddUserGrantRequest{
		UserId:         userID,
		ProjectId:      projectID,
		ProjectGrantId: grantID,
		RoleKeys:       []string{roleAdmin, roleViewer, roleEditor},
	})
	require.NoError(t, err)
	userGrantID := userGrantResp.GetUserGrantId()

	// UpdateProjectGrant only cascades to user grants the query side already
	// returns, so wait for the projection to catch up to all three roles.
	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		grant, err := Client.GetUserGrantByID(grantedOrgCTX, &mgmt_pb.GetUserGrantByIDRequest{
			UserId:  userID,
			GrantId: userGrantID,
		})
		assert.NoError(ct, err)
		assert.ElementsMatch(ct, []string{roleAdmin, roleViewer, roleEditor}, grant.GetUserGrant().GetRoleKeys())
	}, retryDuration, tick)

	// Drop "admin" and "viewer" from the project grant, keeping only "editor".
	// This cascades removeRoleFromUserGrant(["admin","viewer"]) into the user grant.
	_, err = Client.UpdateProjectGrant(OrgCTX, &mgmt_pb.UpdateProjectGrantRequest{
		ProjectId: projectID,
		GrantId:   grantID,
		RoleKeys:  []string{roleEditor},
	})
	require.NoError(t, err)

	// Wait until the cascade has been applied and projected. "admin" (the first
	// removed role) is dropped by both the buggy and fixed code, so its absence
	// is a stable signal that the cascade has converged.
	retryDuration, tick = integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	var finalRoleKeys []string
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		grant, err := Client.GetUserGrantByID(grantedOrgCTX, &mgmt_pb.GetUserGrantByIDRequest{
			UserId:  userID,
			GrantId: userGrantID,
		})
		assert.NoError(ct, err)
		finalRoleKeys = grant.GetUserGrant().GetRoleKeys()
		assert.NotContains(ct, finalRoleKeys, roleAdmin)
	}, retryDuration, tick)

	// Correct expectation: only "editor" survives. With the off-by-one bug the
	// user grant is ["viewer","editor"] — "viewer" was skipped during removal.
	assert.ElementsMatch(t, []string{roleEditor}, finalRoleKeys)
}

// Regression test for the cross-organization user-grant update privilege escalation.
//
// UpdateUserGrant (PUT /management/v1/users/{user_id}/grants/{grant_id}) used to
// load the target grant by ID without scoping it to the caller's organization, so
// a manager in one org could overwrite the roles on a grant owned by an unrelated
// org. An ORG_USER_MANAGER in a separate org the attacker controls must NOT be
// able to update a grant owned by another org; the lookup is now scoped to the
// caller's resource owner, so such a request returns NotFound (matching the
// deactivate/reactivate/remove endpoints).
func TestServer_UpdateUserGrant_crossOrgDenied(t *testing.T) {
	const (
		roleViewer = "viewer"
		roleAdmin  = "admin"
	)

	// Victim org (the default org): project with viewer/admin roles, a user, and a
	// user grant holding only "viewer".
	projectResp, err := Client.AddProject(OrgCTX, &mgmt_pb.AddProjectRequest{
		Name: integration.ProjectName(),
	})
	require.NoError(t, err)
	projectID := projectResp.GetId()

	for _, role := range []string{roleViewer, roleAdmin} {
		_, err = Client.AddProjectRole(OrgCTX, &mgmt_pb.AddProjectRoleRequest{
			ProjectId:   projectID,
			RoleKey:     role,
			DisplayName: role,
		})
		require.NoError(t, err)
	}

	victimUserID := Instance.CreateMachineUser(OrgCTX).GetUserId()
	userGrantResp, err := Client.AddUserGrant(OrgCTX, &mgmt_pb.AddUserGrantRequest{
		UserId:    victimUserID,
		ProjectId: projectID,
		RoleKeys:  []string{roleViewer},
	})
	require.NoError(t, err)
	userGrantID := userGrantResp.GetUserGrantId()

	// A separate org the attacker controls: an ORG_USER_MANAGER machine user with a
	// PAT. ORG_USER_MANAGER carries user.grant.write, so the request clears the API
	// permission interceptor and reaches the command — the org-scoped lookup is
	// what must block it.
	attackerOrgID := Instance.CreateOrganization(IAMOwnerCTX, integration.OrganizationName(), integration.Email()).GetOrganizationId()
	attackerAdminCTX := integration.SetOrgID(IAMOwnerCTX, attackerOrgID)
	_, attackerPAT, err := Instance.CreateMachineUserPATWithMembership(attackerAdminCTX, "ORG_USER_MANAGER")
	require.NoError(t, err)
	attackerCTX := integration.SetOrgID(integration.WithAuthorizationToken(CTX, attackerPAT), attackerOrgID)

	// Wait until the attacker's PAT and org membership are visible, so the API
	// permission interceptor is satisfied and the attack call actually reaches the
	// command. ListUserGrants requires user.grant.read, which ORG_USER_MANAGER has.
	// Without this, the interceptor's own "membership not found" (AUTHZ-cdgFk) is
	// also a NotFound and would make the attack assertion below ambiguous.
	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		_, err := Client.ListUserGrants(attackerCTX, &mgmt_pb.ListUserGrantRequest{})
		assert.NoError(ct, err)
	}, retryDuration, tick)

	// The attack, made once now that the caller is authorized: raise the victim's
	// grant viewer -> admin from the attacker org's context. The org-scoped lookup
	// must reject it as NotFound at the command layer (COMMAND-3M9sd), which
	// distinguishes it from the interceptor's AUTHZ-cdgFk NotFound. Against the
	// unfixed code this call succeeds (err == nil).
	_, err = Client.UpdateUserGrant(attackerCTX, &mgmt_pb.UpdateUserGrantRequest{
		UserId:   victimUserID,
		GrantId:  userGrantID,
		RoleKeys: []string{roleAdmin},
	})
	require.Error(t, err)
	assert.Equal(t, codes.NotFound, status.Code(err))
	assert.Contains(t, status.Convert(err).Message(), "COMMAND-3M9sd")

	// The victim's grant is untouched (read side; tolerate projection lag).
	retryDuration, tick = integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		grant, err := Client.GetUserGrantByID(OrgCTX, &mgmt_pb.GetUserGrantByIDRequest{
			UserId:  victimUserID,
			GrantId: userGrantID,
		})
		assert.NoError(ct, err)
		assert.ElementsMatch(ct, []string{roleViewer}, grant.GetUserGrant().GetRoleKeys())
	}, retryDuration, tick)

	// Positive control: the owning org can still update its own grant, so the fix
	// did not over-restrict legitimate same-org updates. (It would fail with
	// NotChanged if the attack had actually landed admin.)
	_, err = Client.UpdateUserGrant(OrgCTX, &mgmt_pb.UpdateUserGrantRequest{
		UserId:   victimUserID,
		GrantId:  userGrantID,
		RoleKeys: []string{roleAdmin},
	})
	require.NoError(t, err)
}

// Regression test for the cross-organization AddUserGrant privilege escalation on
// the improved-performance precondition path (IMPROVED_PERFORMANCE_USER_GRANT).
//
// With that feature enabled, the AddUserGrant precondition assumed the project
// belonged to the caller's org whenever no project grant id was supplied, and then
// loaded the project and its roles by ID without an owner filter. An
// ORG_USER_MANAGER in a separate org the attacker controls could therefore create a
// user grant on another org's project that was never granted to it. The precondition
// now requires the caller's org to own the project or hold a project grant for it,
// so such a request is rejected (COMMAND-Ohj6r); a project actually granted to the
// caller's org still works, even when its project grant id is omitted.
//
// Runs on its own instance so toggling the instance feature cannot affect other
// tests in this package.
func TestServer_AddUserGrant_crossOrgProjectScoping(t *testing.T) {
	const (
		roleAdmin  = "admin"
		roleViewer = "viewer"
	)

	inst := integration.NewInstance(CTX)
	iamOwnerCTX := inst.WithAuthorization(CTX, integration.UserTypeIAMOwner)
	victimOrgCTX := inst.WithAuthorization(CTX, integration.UserTypeOrgOwner)
	mgmt := inst.Client.Mgmt

	// Enable the improved-performance user-grant path and wait until it is active.
	_, err := inst.Client.FeatureV2.SetInstanceFeatures(iamOwnerCTX, &feature.SetInstanceFeaturesRequest{
		ImprovedPerformance: []feature.ImprovedPerformance{feature.ImprovedPerformance_IMPROVED_PERFORMANCE_USER_GRANT},
	})
	require.NoError(t, err)
	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, 5*time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		f, err := inst.Client.FeatureV2.GetInstanceFeatures(iamOwnerCTX, &feature.GetInstanceFeaturesRequest{Inheritance: true})
		assert.NoError(ct, err)
		assert.Contains(ct, f.GetImprovedPerformance().GetExecutionPaths(), feature.ImprovedPerformance_IMPROVED_PERFORMANCE_USER_GRANT)
	}, retryDuration, tick)

	// Victim org (the instance's default org): a project with an "admin" role, not
	// granted to anyone.
	projectResp, err := mgmt.AddProject(victimOrgCTX, &mgmt_pb.AddProjectRequest{Name: integration.ProjectName()})
	require.NoError(t, err)
	victimProjectID := projectResp.GetId()
	for _, role := range []string{roleAdmin, roleViewer} {
		_, err = mgmt.AddProjectRole(victimOrgCTX, &mgmt_pb.AddProjectRoleRequest{
			ProjectId:   victimProjectID,
			RoleKey:     role,
			DisplayName: role,
		})
		require.NoError(t, err)
	}

	// A separate org the attacker controls, with an ORG_USER_MANAGER machine user.
	attackerOrgID := inst.CreateOrganization(iamOwnerCTX, integration.OrganizationName(), integration.Email()).GetOrganizationId()
	attackerAdminCTX := integration.SetOrgID(iamOwnerCTX, attackerOrgID)
	attackerUserID, attackerPAT, err := inst.CreateMachineUserPATWithMembership(attackerAdminCTX, "ORG_USER_MANAGER")
	require.NoError(t, err)
	attackerCTX := integration.SetOrgID(integration.WithAuthorizationToken(CTX, attackerPAT), attackerOrgID)

	// Wait until the attacker's PAT and membership are visible (so the call reaches
	// the command rather than being rejected by the permission interceptor).
	retryDuration, tick = integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		_, err := mgmt.ListUserGrants(attackerCTX, &mgmt_pb.ListUserGrantRequest{})
		assert.NoError(ct, err)
	}, retryDuration, tick)

	// The attack: create a grant on the victim org's ungranted project. Must be
	// rejected with the fix's own error id (COMMAND-Ohj6r), which the flag-off path
	// does not use — so a green result cannot be the unfixed code. Against the
	// unfixed code this succeeds and returns a grant owned by the attacker org.
	_, err = mgmt.AddUserGrant(attackerCTX, &mgmt_pb.AddUserGrantRequest{
		UserId:    attackerUserID,
		ProjectId: victimProjectID,
		RoleKeys:  []string{roleAdmin},
	})
	require.Error(t, err)
	assert.Equal(t, codes.FailedPrecondition, status.Code(err))
	assert.Contains(t, status.Convert(err).Message(), "COMMAND-Ohj6r")

	// Positive control: the owning org can still grant roles on its own project with
	// the feature enabled, so the fix did not break the common path.
	victimUserID := inst.CreateMachineUser(victimOrgCTX).GetUserId()
	_, err = mgmt.AddUserGrant(victimOrgCTX, &mgmt_pb.AddUserGrantRequest{
		UserId:    victimUserID,
		ProjectId: victimProjectID,
		RoleKeys:  []string{roleAdmin},
	})
	require.NoError(t, err)

	// Delegated case: the victim org grants the project to the attacker org, but with
	// the "viewer" role only. The precondition must resolve the delegating grant even
	// when its id is omitted, and validate roles against the grant's role set.
	_, err = mgmt.AddProjectGrant(victimOrgCTX, &mgmt_pb.AddProjectGrantRequest{
		ProjectId:    victimProjectID,
		GrantedOrgId: attackerOrgID,
		RoleKeys:     []string{roleViewer},
	})
	require.NoError(t, err)

	// A role outside the project grant ("admin" exists on the project but is not in
	// the grant) is refused as an invalid role (COMMAND-mm9F4). Polling until that
	// specific error also waits out project-grant propagation (before which the call
	// is the delegating-grant-not-found COMMAND-Ohj6r).
	retryDuration, tick = integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		_, err := mgmt.AddUserGrant(attackerCTX, &mgmt_pb.AddUserGrantRequest{
			UserId:    attackerUserID,
			ProjectId: victimProjectID,
			RoleKeys:  []string{roleAdmin},
		})
		if assert.Error(ct, err) {
			assert.Equal(ct, codes.FailedPrecondition, status.Code(err))
			assert.Contains(ct, status.Convert(err).Message(), "COMMAND-mm9F4")
		}
	}, retryDuration, tick)

	// A role within the grant ("viewer") succeeds, without naming the project grant
	// id. Grant propagation is already confirmed by the refusal above.
	_, err = mgmt.AddUserGrant(attackerCTX, &mgmt_pb.AddUserGrantRequest{
		UserId:    attackerUserID,
		ProjectId: victimProjectID,
		RoleKeys:  []string{roleViewer},
	})
	require.NoError(t, err)
}
