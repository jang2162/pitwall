; 생성물 — scripts/grammars.mjs 가 아래 원본 쿼리를 이어 붙였다. 손으로 고치지 않는다(출처표 scripts/grammars.toml).

; ---- https://github.com/rest-nvim/tree-sitter-http @ db8b4398de90b6d0b6c780aba96aaa2cd8e9202c — queries/highlights.scm

; Methods
(method) @function.method

; Headers
(header
  name: (_) @constant)

; Variables
(variable_declaration
  name: (identifier) @variable)

; Operators
(comment
  "=" @operator)
(variable_declaration
  "=" @operator)

; keywords
(comment
  "@" @keyword
  name: (_) @keyword)

; Literals
(request
  url: (_) @string.special.url)

(http_version) @constant

; Response
(status_code) @number
(status_text) @string

; Punctuation
[
  "{{"
  "}}"
] @punctuation.bracket

(header
  ":" @punctuation.delimiter)

; external JSON body
(external_body
  path: (_) @string.special.path)

; Comments
[
  (comment)
  (request_separator)
] @comment @spell

; ---- Pitwall scripts/queries/http/highlights.scm (MIT — 원본에 없는 정의를 이 저장소가 직접 썼다)

; 원본 쿼리가 칠하지 않는 머리 값 · 본문 · 변수 참조. 원본 뒤에 이어 붙으므로 같은 노드를 잡으면 이쪽이 이긴다.

; 머리 값(`Content-Type: application/json` 의 `application/json`).
(header
  value: (_) @string)

; 본문. 원본은 언어 주입으로 칠하지만 주입이 없으므로(07 「코드 언어 지원」) 본문 전체를 한 토큰으로 가른다.
[
  (json_body)
  (xml_body)
  (graphql_body)
  (raw_body)
  (multipart_form_data)
] @markup.raw

; 변수 참조(`{{host}}`)의 이름. 머리 값 · URL 안에서도 바깥 토큰보다 안쪽이 보이도록 뒤에 둔다.
(variable
  name: (_) @variable)
