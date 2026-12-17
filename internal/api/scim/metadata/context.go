package metadata

import (
	"context"
	"strings"

	"github.com/zitadel/zitadel/internal/zerrors"
)

const bulkIDPrefix = "bulkid:"

type scimContextKeyType struct{}

var scimContextKey scimContextKeyType

type ScimContextData struct {
	ProvisioningDomain          string
	IgnorePasswordOnCreate      bool
	ExternalIDScopedMetadataKey ScopedKey
	bulkIDMapping               map[string]string
}

func NewScimContextData() ScimContextData {
	return ScimContextData{
		ExternalIDScopedMetadataKey: ScopedKey(KeyExternalId),
		bulkIDMapping:               make(map[string]string),
	}
}

func SetScimContextData(ctx context.Context, data ScimContextData) context.Context {
	return context.WithValue(ctx, scimContextKey, data)
}

func GetScimContextData(ctx context.Context) ScimContextData {
	data, _ := ctx.Value(scimContextKey).(ScimContextData)
	return data
}

func SetScimBulkIDMapping(ctx context.Context, bulkID, zitadelID string) context.Context {
	data := GetScimContextData(ctx)
	data.bulkIDMapping[bulkID] = zitadelID
	return ctx
}

func ResolveScimBulkIDIfNeeded(ctx context.Context, resourceID string) (string, error) {
	// only the "bulkId:" prefix is case-insensitive, the bulkId itself is matched as provided by the client
	if len(resourceID) < len(bulkIDPrefix) || !strings.EqualFold(resourceID[:len(bulkIDPrefix)], bulkIDPrefix) {
		return resourceID, nil
	}

	bulkID := resourceID[len(bulkIDPrefix):]
	data := GetScimContextData(ctx)
	zitadelID, ok := data.bulkIDMapping[bulkID]
	if !ok {
		return bulkID, zerrors.ThrowInvalidArgumentf(nil, "SCIM-BLK4", "Could not resolve bulkID %v to created ID", bulkID)
	}

	return zitadelID, nil
}
