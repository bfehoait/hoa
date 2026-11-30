// Turns a server refusal into a message people can act on, instead of one
// generic sentence for every case. Server functions raise short, plain
// sentences (RAISE EXCEPTION '...' USING ERRCODE='42501'); raw database
// errors (missing grants, functions, tables) are never shown as they can
// expose internal names.

const generic =
  "This action is not available for your account. Contact the HOA office for help.";

// Wording for refusals that are easy to misread.
const friendly: Record<string, string> = {
  "This pass cannot receive that action.":
    "This pass can't be updated any more. It may have expired, already been decided, or be outside its time window.",
  "Office approval is needed first.":
    "The office must approve this gate pass before Security can accept it.",
  "Security must review this pass.":
    "Only Security can accept visitor and delivery passes. Ask an administrator to give your role pass permission.",
  "Review access required.":
    "Your account can't open this review list. Ask an administrator to give your role access to this page.",
  "Own record access required.":
    "Your account can't open your records on this page. Ask an administrator to give your role access to it.",
  "Published content access required.":
    "Your account can't view this published information. Ask an administrator to give your role access to it.",
  "Active membership required.":
    "Your account isn't active right now. Sign in again, or contact the HOA office.",
  "Active account required.":
    "Your account isn't active right now. Sign in again, or contact the HOA office.",
};

// Postgres's own wording for missing privileges or objects: never shown.
const internal =
  /permission denied|function|relation|column|schema|table|policy|violates|constraint|syntax|SQL|\(|\)|::/i;

/** Message for a server permission refusal (SQLSTATE 42501). */
export function permissionErrorMessage(serverMessage: string | undefined) {
  const message = (serverMessage ?? "").trim();
  if (!message) return generic;
  if (friendly[message]) return friendly[message];
  const plain =
    message.length <= 200 &&
    !/[\r\n]/.test(message) &&
    /^[A-Z][^]*[.!]$/.test(message) &&
    !internal.test(message);
  return plain
    ? `${message} Contact the HOA office if you need this access.`
    : generic;
}

/** Message when a database rule (CHECK constraint, 23514) refuses a value. */
export function constraintErrorMessage(serverMessage: string | undefined) {
  const rule = /constraint "([a-z0-9_]{1,63})"/.exec(serverMessage ?? "")?.[1];
  return rule
    ? `The database refused this value (rule: ${rule}). Ask the system administrator to check the setup.`
    : "The database refused this value. Ask the system administrator to check the setup.";
}
