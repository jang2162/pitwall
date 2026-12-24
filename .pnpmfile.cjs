// 선택 peer 를 끊는다. `@develma/ui` 의 `@tailwindcss/vite`(카탈로그를 띄울 때)와 `cva` 의 `typescript`(타입 검사)는 앱 번들에
// 들어가지 않지만, 이 저장소에 이미 있어 pnpm 이 이어 준다. 그러면 빌드 도구(vite · esbuild · lightningcss 와 OS 마다 다른
// 바이너리)가 배포 의존성이 되어 허용 목록 밖 라이선스(MPL-2.0)로 `mise run licenses` 가 실패하고 고지가 OS 마다 달라진다.
// `overrides` 의 `-` 는 선택 peer 를 `*` 로 남겨 듣지 않는다(pnpm 10.33).
const DROPPED = { "@develma/ui": ["@tailwindcss/vite"], cva: ["typescript"] };

module.exports = {
  hooks: {
    readPackage(pkg) {
      for (const peer of DROPPED[pkg.name] ?? []) {
        delete pkg.peerDependencies?.[peer];
        delete pkg.peerDependenciesMeta?.[peer];
      }
      return pkg;
    },
  },
};
