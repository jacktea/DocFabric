import { FixtureApiDefinitionService } from "../fixtures/services/apiDefinitionServiceFixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  effectiveSecurity,
  filterOperations,
  filterSchemas,
  operationGroups,
  operationTag,
  requirementLabel,
  schemaReferences,
  securityLabel,
  typeLabel,
} from "../components/api/apiContract.ts";

async function richContract() {
  const service = new FixtureApiDefinitionService();
  return service.getApiDefinitionContract("api-airplm-contract", 2);
}

test("P6-T004: operations filter by tag/search and group untagged last", async () => {
  const contract = await richContract();
  assert.equal(contract.operations.length, 3);

  const all = filterOperations(contract, "", "");
  assert.equal(all.length, 3);

  const admin = filterOperations(contract, "", "admin");
  assert.deepEqual(
    admin.map((operation) => operation.operationId),
    ["createPet"],
  );

  const searched = filterOperations(contract, "宠物", "");
  assert.deepEqual(searched.map((operation) => operation.operationId).sort(), [
    "createPet",
    "listPets",
  ]);

  const unmatched = filterOperations(contract, "不存在", "");
  assert.equal(unmatched.length, 0);

  const groups = operationGroups(all);
  assert.equal(groups.at(-1)?.tag, "未分类");
  assert.equal(operationTag(all[0]), "pets");
});

test("P6-T004: security OR/AND/explicit-empty/inherited/anonymous semantics", async () => {
  const contract = await richContract();
  const listPets = contract.operations.find(
    (operation) => operation.operationId === "listPets",
  );
  const createPet = contract.operations.find(
    (operation) => operation.operationId === "createPet",
  );
  assert(listPets && createPet);

  // Root requirements are sibling OR groups; schemes inside one requirement are AND.
  assert.deepEqual(contract.security, [
    { bearerAuth: [] },
    { oauth2: ["read"] },
  ]);
  assert.equal(
    requirementLabel({ bearerAuth: [], oauth2: ["read"] }),
    "bearerAuth 且 oauth2（read）",
  );
  assert.equal(requirementLabel({}), "匿名（空 requirement）");

  const inherited = effectiveSecurity(listPets, contract.security);
  assert.equal(inherited.source, "root");
  assert.equal(inherited.requirements.length, 2);
  assert.match(securityLabel(listPets, contract.security), /^继承根级：/);

  const explicitEmpty = effectiveSecurity(createPet, contract.security);
  assert.equal(explicitEmpty.source, "operation");
  assert.deepEqual(explicitEmpty.requirements, []);
  assert.equal(
    securityLabel(createPet, contract.security),
    "显式关闭（security: []）",
  );

  const anonymousOperation = { ...listPets, security: null };
  assert.equal(securityLabel(anonymousOperation, []), "未声明（匿名）");
});

test("P6-T004: 3.1 null is nullable and arrays expose item refs", async () => {
  const contract = await richContract();
  const listPets = contract.operations.find(
    (operation) => operation.operationId === "listPets",
  );
  assert(listPets);
  const parameter = listPets.parameters[0];
  assert.equal(parameter.schema.type, "integer");
  assert.equal(parameter.schema.nullable, true);
  assert.equal(typeLabel(parameter.schema), "integer");
  assert.equal(typeLabel(listPets.responses[0].schema), "array<Pet>");

  const pet = contract.schemas.find((schema) => schema.name === "Pet");
  assert(pet);
  const name = pet.properties.find((property) => property.name === "name");
  assert(name);
  assert.equal(name.type, "string");
  assert.equal(name.nullable, true);
});

test("P6-T004: model references and cycles fold without infinite expansion", async () => {
  const contract = await richContract();
  const pet = contract.schemas.find((schema) => schema.name === "Pet");
  const owner = contract.schemas.find((schema) => schema.name === "Owner");
  assert(pet && owner);
  assert.equal(pet.cycle, true);
  assert.equal(owner.cycle, true);

  const ownerProperty = pet.properties.find(
    (property) => property.name === "owner",
  );
  assert(ownerProperty);
  assert.equal(ownerProperty.ref, "Owner");
  assert.equal(ownerProperty.cycle, true);

  assert.deepEqual(schemaReferences(contract, "Pet"), {
    inbound: ["Owner"],
    outbound: ["Owner"],
  });
  assert.deepEqual(schemaReferences(contract, "Owner"), {
    inbound: ["Pet"],
    outbound: ["Pet"],
  });

  const entity = filterSchemas(contract, "", "entity");
  assert.deepEqual(
    entity.map((schema) => schema.name),
    ["Pet"],
  );
});

test("P6-T004: invalid retained revision exposes unresolved references read-only", async () => {
  const service = new FixtureApiDefinitionService();
  const invalid = await service.getApiDefinitionContract(
    "api-airplm-contract",
    1,
  );
  assert.equal(invalid.revision, 1);
  assert.equal(invalid.unresolvedReferences.length, 1);
  assert.equal(
    invalid.unresolvedReferences[0].ref,
    "#/components/schemas/Missing",
  );
  assert.equal(invalid.operations.length, 1);
  assert.equal(invalid.schemas.length, 1);

  await assert.rejects(
    service.getApiDefinitionContract("api-airplm-contract", 99),
    /NOT_FOUND|404/,
  );
});
