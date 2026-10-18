-- Direct role inputs, never cached effective permissions or publication rights.
CREATE TABLE project_memberships (
  project_id core_id NOT NULL REFERENCES projects(id),
  user_id core_id NOT NULL REFERENCES users(id),
  role core_role NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE TABLE space_role_grants (
  space_id core_id NOT NULL REFERENCES spaces(id),
  user_id core_id NOT NULL REFERENCES users(id),
  role core_role NOT NULL,
  PRIMARY KEY (space_id, user_id)
);
CREATE TABLE document_role_grants (
  document_id core_id NOT NULL REFERENCES documents(id),
  user_id core_id NOT NULL REFERENCES users(id),
  role core_role NOT NULL,
  PRIMARY KEY (document_id, user_id)
);
