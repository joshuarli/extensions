use history
use media
use render

test render_walks_chain_and_renders_roles {
  let body: Map[Any] = {
    title: "Hello chat",
    create_time: 1.0,
    update_time: 2.0,
    conversation_id: "c1",
    mapping: {
      "client-created-root": {id: "client-created-root", parent: null, children: ["u1"], message: null},
      u1: {id: "u1", parent: "client-created-root", children: ["a1"], message: {id: "u1", author: {role: "user"}, create_time: 1.0, content: {content_type: "text", parts: ["Hi there"]}, metadata: {}}},
      a1: {id: "a1", parent: "u1", children: ["t1"], message: {id: "a1", author: {role: "assistant"}, create_time: 1.5, content: {content_type: "code", language: "python3", text: "print(1)"}, metadata: {}}},
      t1: {id: "t1", parent: "a1", children: ["a2"], message: {id: "t1", author: {role: "tool"}, create_time: 1.6, content: {content_type: "execution_output", text: "1"}, metadata: {}}},
      a2: {id: "a2", parent: "t1", children: [], message: {id: "a2", author: {role: "assistant"}, create_time: 1.7, content: {content_type: "multimodal_text", parts: ["Done."]}, metadata: {}}},
    },
  }
  let out = render.render(body, "Hello chat", [])?
  assert out == "# Hello chat\n\n## User\n\nHi there\n\n## Assistant\n\n```python3\nprint(1)\n```\n\n## Tool\n\n```\n1\n```\n\n## Assistant\n\nDone.\n", out
}

test render_skips_empty_and_unknown_and_titles_empty {
  let body: Map[Any] = {
    title: "",
    mapping: {
      "client-created-root": {id: "client-created-root", parent: null, children: ["u1"], message: null},
      u1: {id: "u1", parent: "client-created-root", children: ["a1"], message: {id: "u1", author: {role: "user"}, content: {content_type: "text", parts: [""]}, metadata: {}}},
      a1: {id: "a1", parent: "u1", children: [], message: {id: "a1", author: {role: "assistant"}, content: {content_type: "thoughts", thoughts: [{summary: "thinking"}]}, metadata: {}}},
    },
  }
  assert render.render(body, "", []) is Err(_)
}

test render_notes_attachments_by_media_filename {
  let body: Map[Any] = {
    title: "files",
    mapping: {
      "client-created-root": {id: "client-created-root", parent: null, children: ["u1"], message: null},
      u1: {id: "u1", parent: "client-created-root", children: [], message: {id: "u1", author: {role: "user"}, content: {content_type: "text", parts: ["see attached"]}, metadata: {attachments: [{id: "file_1", library_file_id: "lib-1", name: "notes.md", mime_type: "text/markdown"}]}}},
    },
  }
  let pointers = media.collect(body)?
  assert pointers.len() == 1
  assert pointers[0].id == "file_1"
  assert pointers[0].filename == "notes.md-aed92d3f.bin", pointers[0].filename ?? ""
  let out = render.render(body, "files", pointers)?
  assert "Attached: notes.md — media/" in out, out
  assert "lib-1" not in out, out
}

test render_rejects_non_object_and_missing_mapping {
  assert render.render(json.decode("[]")?, "x", []) is Err(_)
  assert render.render({title: "x"}, "x", []) is Err(_)
}
