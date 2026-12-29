//go:build integration

package user_test

import (
	"context"
	"testing"
	"time"

	"github.com/muhlemmer/gu"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"

	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/pkg/grpc/org/v2"
	"github.com/zitadel/zitadel/pkg/grpc/user/v2"
)

// orgOwnerCTX returns a context of a machine user with ORG_OWNER on the given organization only.
func orgOwnerCTX(t *testing.T, orgID string) context.Context {
	_, pat, err := Instance.CreateMachineUserPATWithMembership(integration.SetOrgID(IamCTX, orgID), "ORG_OWNER")
	require.NoError(t, err)
	return integration.WithAuthorizationToken(CTX, pat)
}

// createMachineWithID retries until the membership of the caller is projected.
func createMachineWithID(t *testing.T, ctx context.Context, orgID, userID string) {
	retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
	require.EventuallyWithT(t, func(ct *assert.CollectT) {
		_, err := Client.CreateUser(ctx, &user.CreateUserRequest{
			UserId:         &userID,
			OrganizationId: orgID,
			Username:       gu.Ptr(integration.Username()),
			UserType: &user.CreateUserRequest_Machine_{
				Machine: &user.CreateUserRequest_Machine{Name: "machine"},
			},
		})
		assert.NoError(ct, err)
	}, retryDuration, tick)
}

// TestServer_AddPersonalAccessToken_UserDeletedAndCreatedInOtherOrg makes sure the
// owner of the organization where the user ID was used before cannot issue a token
// for the user that now lives in another organization.
func TestServer_AddPersonalAccessToken_UserDeletedAndCreatedInOtherOrg(t *testing.T) {
	userID := integration.ID()
	firstOrg := Instance.CreateOrganization(IamCTX, integration.OrganizationName(), integration.Email())
	firstOwnerCTX := orgOwnerCTX(t, firstOrg.GetOrganizationId())
	createMachineWithID(t, firstOwnerCTX, firstOrg.GetOrganizationId(), userID)
	_, err := Client.DeleteUser(firstOwnerCTX, &user.DeleteUserRequest{UserId: userID})
	require.NoError(t, err)

	secondOrg := Instance.CreateOrganization(IamCTX, integration.OrganizationName(), integration.Email())
	createMachineWithID(t, IamCTX, secondOrg.GetOrganizationId(), userID)

	_, err = Client.AddPersonalAccessToken(firstOwnerCTX, &user.AddPersonalAccessTokenRequest{
		UserId:         userID,
		ExpirationDate: timestamppb.New(time.Now().Add(time.Hour)),
	})
	// a caller without a membership in the organization of the user gets NotFound
	require.Equal(t, codes.NotFound, status.Code(err), err)
}

// TestServer_AddCredentials_UserIDOfRemovedOrg makes sure the owner of a new organization
// can use the ID of a user of a removed organization and issue credentials for it.
func TestServer_AddCredentials_UserIDOfRemovedOrg(t *testing.T) {
	userID := integration.ID()
	firstOrg := Instance.CreateOrganization(IamCTX, integration.OrganizationName(), integration.Email())
	createMachineWithID(t, IamCTX, firstOrg.GetOrganizationId(), userID)
	_, err := Instance.Client.OrgV2.DeleteOrganization(IamCTX, &org.DeleteOrganizationRequest{OrganizationId: firstOrg.GetOrganizationId()})
	require.NoError(t, err)

	secondOrg := Instance.CreateOrganization(IamCTX, integration.OrganizationName(), integration.Email())
	secondOwnerCTX := orgOwnerCTX(t, secondOrg.GetOrganizationId())
	createMachineWithID(t, secondOwnerCTX, secondOrg.GetOrganizationId(), userID)

	_, err = Client.AddPersonalAccessToken(secondOwnerCTX, &user.AddPersonalAccessTokenRequest{
		UserId:         userID,
		ExpirationDate: timestamppb.New(time.Now().Add(time.Hour)),
	})
	require.NoError(t, err)
	_, err = Client.AddKey(secondOwnerCTX, &user.AddKeyRequest{
		UserId:         userID,
		ExpirationDate: timestamppb.New(time.Now().Add(time.Hour)),
	})
	require.NoError(t, err)
	_, err = Client.AddSecret(secondOwnerCTX, &user.AddSecretRequest{UserId: userID})
	require.NoError(t, err)
}
