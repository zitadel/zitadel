//go:build integration

package admin_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/integration"
	admin_pb "github.com/zitadel/zitadel/pkg/grpc/admin"
	"github.com/zitadel/zitadel/pkg/grpc/org/v2"
	"github.com/zitadel/zitadel/pkg/grpc/user/v2"
)

func TestServer_SetUpOrg_CustomDomain(t *testing.T) {
	// newInstance creates an instance with the given domain verification setting
	// and a user with a login name on the returned domain in another organization.
	newInstance := func(t *testing.T, validateOrgDomains bool) (instance *integration.Instance, ctx context.Context, orgDomain, otherUserID, otherUsername string) {
		instance = integration.NewInstance(CTX)
		ctx = instance.WithAuthorization(CTX, integration.UserTypeIAMOwner)
		policy, err := instance.Client.Admin.GetDomainPolicy(ctx, &admin_pb.GetDomainPolicyRequest{})
		require.NoError(t, err)
		// updating the policy without any change returns an error
		if policy.GetPolicy().GetValidateOrgDomains() != validateOrgDomains || policy.GetPolicy().GetUserLoginMustBeDomain() {
			_, err = instance.Client.Admin.UpdateDomainPolicy(ctx, &admin_pb.UpdateDomainPolicyRequest{
				UserLoginMustBeDomain:                  false,
				ValidateOrgDomains:                     validateOrgDomains,
				SmtpSenderAddressMatchesInstanceDomain: policy.GetPolicy().GetSmtpSenderAddressMatchesInstanceDomain(),
			})
			require.NoError(t, err)
		}

		orgDomain = integration.DomainName()
		otherOrg, err := instance.Client.OrgV2.AddOrganization(ctx, &org.AddOrganizationRequest{
			Name: integration.OrganizationName(),
		})
		require.NoError(t, err)
		otherUsername = integration.Username() + "@" + orgDomain
		otherUserID = instance.CreateHumanUserVerified(ctx, otherOrg.GetOrganizationId(), otherUsername, "").GetUserId()
		return instance, ctx, orgDomain, otherUserID, otherUsername
	}
	setUpOrg := func(t *testing.T, instance *integration.Instance, ctx context.Context, orgDomain string, isDomainVerified bool) string {
		resp, err := instance.Client.Admin.SetUpOrg(ctx, &admin_pb.SetUpOrgRequest{
			Org: &admin_pb.SetUpOrgRequest_Org{
				Name:             integration.OrganizationName(),
				Domain:           orgDomain,
				IsDomainVerified: isDomainVerified,
			},
			User: &admin_pb.SetUpOrgRequest_Human_{
				Human: &admin_pb.SetUpOrgRequest_Human{
					UserName: integration.Username(),
					Profile: &admin_pb.SetUpOrgRequest_Human_Profile{
						FirstName: "Mickey",
						LastName:  "Mouse",
					},
					Email: &admin_pb.SetUpOrgRequest_Human_Email{
						Email:           integration.Email(),
						IsEmailVerified: true,
					},
				},
			},
		})
		require.NoError(t, err)
		return resp.GetOrgId()
	}
	awaitDomain := func(t *testing.T, instance *integration.Instance, ctx context.Context, orgID, orgDomain string, verified bool) {
		retryDuration, tick := integration.WaitForAndTickWithMaxDuration(ctx, time.Minute)
		require.EventuallyWithT(t, func(collect *assert.CollectT) {
			res, err := instance.Client.OrgV2.ListOrganizationDomains(ctx, &org.ListOrganizationDomainsRequest{
				OrganizationId: orgID,
			})
			require.NoError(collect, err)
			var found *org.Domain
			for _, d := range res.GetDomains() {
				if d.GetDomain() == orgDomain {
					found = d
				}
			}
			if assert.NotNil(collect, found, "domain not found") {
				assert.Equal(collect, verified, found.GetIsVerified())
			}
		}, retryDuration, tick, "domain not in expected state")
	}
	awaitUserClaimed := func(t *testing.T, instance *integration.Instance, ctx context.Context, userID, username string) {
		retryDuration, tick := integration.WaitForAndTickWithMaxDuration(ctx, time.Minute)
		require.EventuallyWithT(t, func(collect *assert.CollectT) {
			u, err := instance.Client.UserV2.GetUserByID(ctx, &user.GetUserByIDRequest{UserId: userID})
			require.NoError(collect, err)
			assert.NotEqual(collect, username, u.GetUser().GetUsername())
			assert.Contains(collect, u.GetUser().GetUsername(), "@temporary.")
		}, retryDuration, tick, "user not claimed in time")
	}

	t.Run("verification required, added as verified, user claimed", func(t *testing.T) {
		instance, ctx, orgDomain, otherUserID, otherUsername := newInstance(t, true)
		orgID := setUpOrg(t, instance, ctx, orgDomain, true)
		awaitDomain(t, instance, ctx, orgID, orgDomain, true)
		awaitUserClaimed(t, instance, ctx, otherUserID, otherUsername)
	})

	t.Run("verification required, not added as verified, user not claimed", func(t *testing.T) {
		instance, ctx, orgDomain, otherUserID, otherUsername := newInstance(t, true)
		orgID := setUpOrg(t, instance, ctx, orgDomain, false)
		awaitDomain(t, instance, ctx, orgID, orgDomain, false)
		u, err := instance.Client.UserV2.GetUserByID(ctx, &user.GetUserByIDRequest{UserId: otherUserID})
		require.NoError(t, err)
		assert.Equal(t, otherUsername, u.GetUser().GetUsername())
	})

	t.Run("verification not required, user claimed without flag", func(t *testing.T) {
		instance, ctx, orgDomain, otherUserID, otherUsername := newInstance(t, false)
		orgID := setUpOrg(t, instance, ctx, orgDomain, false)
		awaitDomain(t, instance, ctx, orgID, orgDomain, true)
		awaitUserClaimed(t, instance, ctx, otherUserID, otherUsername)
	})
}
