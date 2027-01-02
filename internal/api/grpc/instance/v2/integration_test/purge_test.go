//go:build integration

package instance_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/zitadel/zitadel/internal/integration"
	"github.com/zitadel/zitadel/pkg/grpc/instance/v2"
)

func TestPurgeInstance(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Minute)
	defer cancel()

	ctxWithSysAuthZ := integration.WithSystemAuthorization(ctx)

	activeInst := integration.NewInstance(ctxWithSysAuthZ)
	instanceOwnerCtx := activeInst.WithAuthorizationToken(t.Context(), integration.UserTypeIAMOwner)
	removedInst := integration.NewInstance(ctxWithSysAuthZ)
	_, err := removedInst.Client.InstanceV2.DeleteInstance(ctxWithSysAuthZ, &instance.DeleteInstanceRequest{InstanceId: removedInst.ID()})
	require.NoError(t, err)

	tt := []struct {
		testName          string
		inputRequest      *instance.PurgeInstanceRequest
		inputContext      context.Context
		expectedErrorCode codes.Code
		expectedErrorMsg  string
	}{
		{
			testName:          "when invalid context should return unauthN error",
			inputRequest:      &instance.PurgeInstanceRequest{InstanceId: activeInst.ID()},
			inputContext:      t.Context(),
			expectedErrorCode: codes.Unauthenticated,
			expectedErrorMsg:  "auth header missing",
		},
		{
			testName:          "when instance token for own instance should return unauthZ error",
			inputRequest:      &instance.PurgeInstanceRequest{InstanceId: activeInst.ID()},
			inputContext:      instanceOwnerCtx,
			expectedErrorCode: codes.PermissionDenied,
			expectedErrorMsg:  "No matching permissions found (AUTH-5mWD2)",
		},
		{
			testName:          "when unknown id should return not found error",
			inputRequest:      &instance.PurgeInstanceRequest{InstanceId: activeInst.ID() + "unknown"},
			inputContext:      ctxWithSysAuthZ,
			expectedErrorCode: codes.NotFound,
			expectedErrorMsg:  "Errors.Instance.NotFound (COMMA-Pu8hYt)",
		},
		{
			testName:     "when instance is active should delete and request purge",
			inputRequest: &instance.PurgeInstanceRequest{InstanceId: activeInst.ID()},
			inputContext: ctxWithSysAuthZ,
		},
		{
			testName:     "when instance is already removed should request purge",
			inputRequest: &instance.PurgeInstanceRequest{InstanceId: removedInst.ID()},
			inputContext: ctxWithSysAuthZ,
		},
	}

	for _, tc := range tt {
		t.Run(tc.testName, func(t *testing.T) {
			res, err := activeInst.Client.InstanceV2.PurgeInstance(tc.inputContext, tc.inputRequest)

			assert.Equal(t, tc.expectedErrorCode, status.Code(err))
			assert.Equal(t, tc.expectedErrorMsg, status.Convert(err).Message())
			if tc.expectedErrorMsg == "" {
				require.NotNil(t, res)
				require.NotNil(t, res.GetPurgeRequestDate())
			}
		})
	}

	t.Run("when purge was already requested should return the same request date", func(t *testing.T) {
		first, err := activeInst.Client.InstanceV2.PurgeInstance(ctxWithSysAuthZ, &instance.PurgeInstanceRequest{InstanceId: removedInst.ID()})
		require.NoError(t, err)
		second, err := activeInst.Client.InstanceV2.PurgeInstance(ctxWithSysAuthZ, &instance.PurgeInstanceRequest{InstanceId: removedInst.ID()})
		require.NoError(t, err)
		assert.Equal(t, first.GetPurgeRequestDate().AsTime(), second.GetPurgeRequestDate().AsTime())
	})

	// Called on the host of the purged instance, the request context contains that instance.
	// The purge request must still be stored on the system level, otherwise it is not found again.
	t.Run("when called on the host of the instance should return the same request date", func(t *testing.T) {
		inst := integration.NewInstance(ctxWithSysAuthZ)
		first, err := inst.Client.InstanceV2.PurgeInstance(ctxWithSysAuthZ, &instance.PurgeInstanceRequest{InstanceId: inst.ID()})
		require.NoError(t, err)
		second, err := inst.Client.InstanceV2.PurgeInstance(ctxWithSysAuthZ, &instance.PurgeInstanceRequest{InstanceId: inst.ID()})
		require.NoError(t, err)
		assert.Equal(t, first.GetPurgeRequestDate().AsTime(), second.GetPurgeRequestDate().AsTime())
	})

}
