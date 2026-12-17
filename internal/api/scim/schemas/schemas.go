package schemas

import (
	"context"
	"path"
	"time"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/api/http"
)

type ScimSchemaType string
type ScimResourceTypeSingular string
type ScimResourceTypePlural string

const (
	idPrefixMessages        = "urn:ietf:params:scim:api:messages:2.0:"
	idPrefixCore            = "urn:ietf:params:scim:schemas:core:2.0:"
	idPrefixZitadelMessages = "urn:ietf:params:scim:api:zitadel:messages:2.0:"

	IdUser                  ScimSchemaType = idPrefixCore + "User"
	IdGroup                 ScimSchemaType = idPrefixCore + "Group"
	IdServiceProviderConfig ScimSchemaType = idPrefixCore + "ServiceProviderConfig"
	IdResourceType          ScimSchemaType = idPrefixCore + "ResourceType"
	IdSchema                ScimSchemaType = idPrefixCore + "Schema"
	IdListResponse          ScimSchemaType = idPrefixMessages + "ListResponse"
	IdPatchOperation        ScimSchemaType = idPrefixMessages + "PatchOp"
	IdSearchRequest         ScimSchemaType = idPrefixMessages + "SearchRequest"
	IdBulkRequest           ScimSchemaType = idPrefixMessages + "BulkRequest"
	IdBulkResponse          ScimSchemaType = idPrefixMessages + "BulkResponse"
	IdError                 ScimSchemaType = idPrefixMessages + "Error"
	IdZitadelErrorDetail    ScimSchemaType = idPrefixZitadelMessages + "ErrorDetail"

	UserResourceType  ScimResourceTypeSingular = "User"
	UsersResourceType ScimResourceTypePlural   = "Users"

	GroupResourceType  ScimResourceTypeSingular = "Group"
	GroupsResourceType ScimResourceTypePlural   = "Groups"

	ServiceProviderConfigResourceType  ScimResourceTypeSingular = "ServiceProviderConfig"
	ServiceProviderConfigsResourceType ScimResourceTypePlural   = "ServiceProviderConfig"

	SchemaResourceType  ScimResourceTypeSingular = "Schema"
	SchemasResourceType ScimResourceTypePlural   = "Schemas"

	ResourceTypeResourceType  ScimResourceTypeSingular = "ResourceType"
	ResourceTypesResourceType ScimResourceTypePlural   = "ResourceTypes"

	HandlerPrefix = "/scim/v2"
)

type Resource struct {
	ID      string           `json:"-"`
	Schemas []ScimSchemaType `json:"schemas"`
	Meta    *ResourceMeta    `json:"meta"`
}

type ResourceMeta struct {
	ResourceType ScimResourceTypeSingular `json:"resourceType"`
	Created      *time.Time               `json:"created,omitempty"`
	LastModified *time.Time               `json:"lastModified,omitempty"`
	Version      string                   `json:"version,omitempty"`
	Location     string                   `json:"location,omitempty"`
}

type ResourceType struct {
	*Resource
	ID          ScimResourceTypeSingular `json:"id"`
	Name        ScimResourceTypeSingular `json:"name"`
	Endpoint    string                   `json:"endpoint"`
	Schema      ScimSchemaType           `json:"schema"`
	Description string                   `json:"description"`
}

type ResourceSchema struct {
	*Resource
	ID          ScimSchemaType           `json:"id"`
	Name        ScimResourceTypeSingular `json:"name"`
	PluralName  ScimResourceTypePlural   `json:"-"`
	Description string                   `json:"description,omitempty"`
	Attributes  []*SchemaAttribute       `json:"attributes"`
}

type SchemaAttribute struct {
	Name            string                    `json:"name"`
	Description     string                    `json:"description"`
	Type            SchemaAttributeType       `json:"type"`
	SubAttributes   []*SchemaAttribute        `json:"subAttributes,omitempty"`
	MultiValued     bool                      `json:"multiValued"`
	Required        bool                      `json:"required"`
	CanonicalValues []string                  `json:"canonicalValues,omitempty"`
	CaseExact       bool                      `json:"caseExact"`
	Mutability      SchemaAttributeMutability `json:"mutability"`
	Returned        SchemaAttributeReturned   `json:"returned"`
	Uniqueness      SchemaAttributeUniqueness `json:"uniqueness"`
	ReferenceTypes  []string                  `json:"referenceTypes,omitempty"`
}

type SchemaAttributeType string

const (
	SchemaAttributeTypeString    SchemaAttributeType = "string"
	SchemaAttributeTypeBoolean   SchemaAttributeType = "boolean"
	SchemaAttributeTypeDecimal   SchemaAttributeType = "decimal"
	SchemaAttributeTypeInteger   SchemaAttributeType = "integer"
	SchemaAttributeTypeDateTime  SchemaAttributeType = "dateTime"
	SchemaAttributeTypeComplex   SchemaAttributeType = "complex"
	SchemaAttributeTypeReference SchemaAttributeType = "reference"
)

type SchemaAttributeMutability string

const (
	SchemaAttributeMutabilityReadWrite SchemaAttributeMutability = "readWrite"
	SchemaAttributeMutabilityWriteOnly SchemaAttributeMutability = "writeOnly"
	SchemaAttributeMutabilityReadOnly  SchemaAttributeMutability = "readOnly"
)

type SchemaAttributeReturned string

const (
	SchemaAttributeReturnedAlways  SchemaAttributeReturned = "always"
	SchemaAttributeReturnedNever   SchemaAttributeReturned = "never"
	SchemaAttributeReturnedDefault SchemaAttributeReturned = "default"
)

type SchemaAttributeUniqueness string

const (
	SchemaAttributeUniquenessNone   SchemaAttributeUniqueness = "none"
	SchemaAttributeUniquenessServer SchemaAttributeUniqueness = "server"
)

func (s *ResourceType) GetSchemas() []ScimSchemaType {
	return s.Resource.Schemas
}

func (s *ResourceType) GetResource() *Resource {
	return s.Resource
}

func (s *ResourceSchema) GetSchemas() []ScimSchemaType {
	return s.Resource.Schemas
}

func (s *ResourceSchema) GetResource() *Resource {
	return s.Resource
}

// ToResourceType builds the resource type of the schema.
// The endpoint is relative to the base URL, e.g. "/Users" (RFC 7643, section 6).
func (s *ResourceSchema) ToResourceType(ctx context.Context, orgID string) *ResourceType {
	return &ResourceType{
		Resource: &Resource{
			Schemas: []ScimSchemaType{IdResourceType},
			ID:      string(s.Name),
			Meta: &ResourceMeta{
				ResourceType: ResourceTypeResourceType,
				Location:     BuildLocationWithOrg(ctx, orgID, ResourceTypesResourceType, string(s.Name)),
			},
		},
		ID:          s.Name,
		Name:        s.Name,
		Endpoint:    "/" + string(s.PluralName),
		Schema:      s.ID,
		Description: s.Description,
	}
}

func BuildLocationForResource(ctx context.Context, resourceName ScimResourceTypePlural, id string) string {
	return BuildLocationWithOrg(ctx, authz.GetCtxData(ctx).OrgID, resourceName, id)
}

func BuildLocationWithOrg(ctx context.Context, orgID string, resourceName ScimResourceTypePlural, id string) string {
	return http.DomainContext(ctx).Origin() + path.Join(HandlerPrefix, orgID, string(resourceName), id)
}
