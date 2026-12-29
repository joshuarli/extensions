import { Schema } from "effect";
import { decodeXshPage } from "../../lib/xsh-tool.ts";
import { parseFolders, parseUserList, type ParsedFolders, type ParsedUserList } from "../../x-archive-core/src/parser.ts";

const script = "x-archive/decode.xsh";
const page = { valid: Schema.Boolean, nextCursor: Schema.NullOr(Schema.String) };
const folders = Schema.decodeUnknownSync(Schema.Struct({
  ...page,
  folders: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
}));
const users = Schema.decodeUnknownSync(Schema.Struct({
  ...page,
  users: Schema.Array(Schema.Struct({
    user_id: Schema.String, handle: Schema.String, name: Schema.NullOr(Schema.String), observed_at: Schema.String,
  })),
  unsupported: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  detail: Schema.optionalKey(Schema.String),
}));

export function decodeFolders(data: unknown): ParsedFolders {
  const parsed = folders(decodeXshPage(script, ["folders"], data, () => parseFolders(data)));
  return { ...parsed, folders: [...parsed.folders] };
}

export function decodeUserList(data: unknown, observedAt: string): ParsedUserList {
  const parsed = users(decodeXshPage(script, ["users", observedAt], data, () => parseUserList(data, observedAt)));
  return { ...parsed, users: [...parsed.users] };
}
