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
