import { Schema } from "effect";

export const GraphQLResponseSchema = Schema.Struct({
  status: Schema.Unknown,
  data: Schema.NullOr(Schema.Unknown),
  errors: Schema.optional(Schema.Array(Schema.Unknown)),
  errorSummary: Schema.optional(Schema.Unknown),
});

export const GraphQLDataSchema = Schema.Record(Schema.String, Schema.Unknown);

export const FeedConnectionSchema = Schema.Struct({
  edges: Schema.Array(Schema.Unknown),
  page_info: Schema.Struct({
    has_next_page: Schema.Boolean,
    end_cursor: Schema.NullOr(Schema.String),
  }),
});
