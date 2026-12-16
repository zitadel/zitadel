package schemas

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type testMembership struct {
	Value string `json:"value"`
	Type  string `json:"type,omitempty" scim:"canonicalValues=direct|indirect"`
	Ref   string `json:"$ref,omitempty" scim:"referenceTypes=Group"`
}

type testResource struct {
	Name     string            `json:"name" scim:"required"`
	Password WriteOnlyString   `json:"password,omitempty"`
	Groups   []*testMembership `json:"groups,omitempty" scim:"readOnly"`
	Ignored  string            `json:"ignored" scim:"ignoreInSchema"`
}

func TestBuildSchema(t *testing.T) {
	schema := BuildSchema(SchemaBuilderArgs{
		ID:           "urn:test",
		Name:         "Test",
		EndpointName: "Tests",
		Resource:     new(testResource),
	})

	require.Len(t, schema.Attributes, 3)
	name, password, groups := schema.Attributes[0], schema.Attributes[1], schema.Attributes[2]

	assert.Equal(t, "name", name.Name)
	assert.True(t, name.Required)
	assert.Equal(t, SchemaAttributeMutabilityReadWrite, name.Mutability)
	assert.Equal(t, SchemaAttributeReturnedDefault, name.Returned)
	assert.Empty(t, name.CanonicalValues)
	assert.Empty(t, name.ReferenceTypes)

	assert.Equal(t, SchemaAttributeMutabilityWriteOnly, password.Mutability)
	assert.Equal(t, SchemaAttributeReturnedNever, password.Returned)

	assert.Equal(t, SchemaAttributeTypeComplex, groups.Type)
	assert.True(t, groups.MultiValued)
	assert.Equal(t, SchemaAttributeMutabilityReadOnly, groups.Mutability)
	require.Len(t, groups.SubAttributes, 3)
	for _, subAttribute := range groups.SubAttributes {
		assert.Equal(t, SchemaAttributeMutabilityReadOnly, subAttribute.Mutability, "sub-attribute %s of a read-only attribute", subAttribute.Name)
	}

	membershipType, ref := groups.SubAttributes[1], groups.SubAttributes[2]
	assert.Equal(t, SchemaAttributeTypeString, membershipType.Type)
	assert.Equal(t, []string{"direct", "indirect"}, membershipType.CanonicalValues)
	assert.Equal(t, "$ref", ref.Name)
	assert.Equal(t, SchemaAttributeTypeReference, ref.Type)
	assert.Equal(t, []string{"Group"}, ref.ReferenceTypes)
}

func TestGetTagOptionValues(t *testing.T) {
	tests := []struct {
		name    string
		options []string
		want    []string
	}{
		{name: "single value", options: []string{"required", "canonicalValues=User"}, want: []string{"User"}},
		{name: "multiple values", options: []string{"canonicalValues=direct|indirect"}, want: []string{"direct", "indirect"}},
		{name: "empty value", options: []string{"canonicalValues="}, want: nil},
		{name: "missing option", options: []string{"required"}, want: nil},
		{name: "option name is not a prefix", options: []string{"canonicalValuesX=User"}, want: nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, getTagOptionValues(tt.options, "canonicalValues"))
		})
	}
}
