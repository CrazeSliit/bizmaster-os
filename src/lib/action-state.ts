/** Result of a server action, shared by the server runner and client forms. */
export interface ActionState {
  ok: boolean;
  message?: string;
  error?: string;
  code?: string;
  fieldErrors?: Record<string, string>;
  /** Small payloads for the client (e.g. backup codes, CSV). */
  data?: unknown;
  /** Changes on every submit so client effects can react to repeat results. */
  at?: number;
}
