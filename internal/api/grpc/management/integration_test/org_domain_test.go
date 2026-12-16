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
	admin_pb "github.com/zitadel/zitadel/pkg/grpc/admin"
	mgmt_pb "github.com/zitadel/zitadel/pkg/grpc/management"
	org_pb "github.com/zitadel/zitadel/pkg/grpc/org"
)

func TestServer_AddOrgDomain_Verified(t *testing.T) {
	organization := Instance.CreateOrganization(IAMOwnerCTX, integration.OrganizationName(), integration.Email())
	_, err := Instance.Client.Admin.AddCustomDomainPolicy(IAMOwnerCTX, &admin_pb.AddCustomDomainPolicyRequest{
		OrgId:              organization.GetOrganizationId(),
		ValidateOrgDomains: true,
	})
	require.NoError(t, err)
	orgCTX := integration.SetOrgID(IAMOwnerCTX, organization.GetOrganizationId())

	getDomain := func(collect assert.TestingT, domain string) *org_pb.Domain {
		res, err := Client.ListOrgDomains(orgCTX, &mgmt_pb.ListOrgDomainsRequest{})
		if !assert.NoError(collect, err) {
			return nil
		}
		for _, d := range res.GetResult() {
			if d.GetDomainName() == domain {
				return d
			}
		}
		return nil
	}
	awaitVerified := func(t *testing.T, domain string, verified bool) {
		retryDuration, tick := integration.WaitForAndTickWithMaxDuration(CTX, time.Minute)
		require.EventuallyWithT(t, func(collect *assert.CollectT) {
			got := getDomain(collect, domain)
			if assert.NotNil(collect, got) {
				assert.Equal(collect, verified, got.GetIsVerified())
			}
		}, retryDuration, tick, "domain not found in time")
	}

	t.Run("add domain without flag, pending", func(t *testing.T) {
		domain := integration.DomainName()
		_, err := Client.AddOrgDomain(orgCTX, &mgmt_pb.AddOrgDomainRequest{
			Domain: domain,
		})
		require.NoError(t, err)
		awaitVerified(t, domain, false)
	})

	t.Run("add verified domain", func(t *testing.T) {
		domain := integration.DomainName()
		_, err := Client.AddOrgDomain(orgCTX, &mgmt_pb.AddOrgDomainRequest{
			Domain:     domain,
			IsVerified: true,
		})
		require.NoError(t, err)
		awaitVerified(t, domain, true)
	})

	t.Run("mark pending domain as verified", func(t *testing.T) {
		domain := integration.DomainName()
		_, err := Client.AddOrgDomain(orgCTX, &mgmt_pb.AddOrgDomainRequest{
			Domain: domain,
		})
		require.NoError(t, err)
		awaitVerified(t, domain, false)

		_, err = Client.AddOrgDomain(orgCTX, &mgmt_pb.AddOrgDomainRequest{
			Domain:     domain,
			IsVerified: true,
		})
		require.NoError(t, err)
		awaitVerified(t, domain, true)
	})

	t.Run("org owner is not allowed to add verified domain", func(t *testing.T) {
		_, err := Client.AddOrgDomain(OrgCTX, &mgmt_pb.AddOrgDomainRequest{
			Domain:     integration.DomainName(),
			IsVerified: true,
		})
		require.Equal(t, codes.PermissionDenied, status.Code(err))
	})
}
