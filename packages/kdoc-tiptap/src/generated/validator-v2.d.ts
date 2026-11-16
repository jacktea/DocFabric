// Types for the generated standalone Ajv function; implementation is Schema-derived.
interface ValidationError {
  instancePath: string;
  keyword: string;
  params: Record<string, string>;
  message?: string;
}
declare const validate: {
  (value: unknown): boolean;
  errors?: ValidationError[] | null;
};
export default validate;
