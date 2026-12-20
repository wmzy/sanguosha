import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import eslintConfigPrettier from 'eslint-config-prettier';

// ─── 引擎分层导入边界:pattern 定义(no-restricted-imports) ───
// 依赖方向:types → core/atoms/rules → flows → view → skills → modes(组合根),
// 且组合根之外的层(type/core/atoms/rules/flows/util/view/data)不得导入任何 skills/*
// (见 docs/architecture/引擎架构.md §9)。
const engineRuntimeDep = {
  group: ['**/client/**', '**/server/**', '**/ai-mcp/**'],
  message: '引擎层禁止反向依赖 client/server/ai-mcp(见 docs/architecture/引擎架构.md §1)。',
};
const heroSkillImport = {
  // 非 skills 层不得导入任何 skills/*(武将/装备技能模块与卡牌层皆然):
  // CardEffect 查表走容器 flows/card-effect-registry.ts,注册由显式触发点完成。
  regex: '(^|\\/)skills\\/',
  message: '非 skills 层不得导入 skills/*(武将/装备技能、卡牌层均含):通用编排下沉 flows、声明数据放 data;CardEffect 查表用 flows/card-effect-registry.ts,注册走显式触发点(modes/bootstrap.ts、setup.ts、gameViewHelpers.ts、skills/lifecycle)。',
};
const flowsImport = {
  group: ['**/flows/**'],
  message: 'types/core/atoms/rules 是基础层,不得导入 flows(依赖方向 flows → core/atoms/rules,反向会成环)。',
};
const viewImport = {
  group: ['**/view/**'],
  message: '基础层/编排层不得导入 view:视图投影单向依赖引擎状态,反向会把展示逻辑拖进结算流程。',
};
const dataImport = {
  group: ['**/data/**'],
  message: 'flows 不得导入 data:通用编排与具体卡牌/武将声明解耦,数据由调用方(skills/规则)传入。',
};
const runtimeImportFromTypes = {
  regex: '^(\\.\\./)+(core|atoms|flows|rules|view|skills|util|data|modes)(\\/|$)',
  message: 'types 层是纯类型声明,不得导入运行时模块(core/atoms/flows/rules/view/skills/util/data/modes),否则类型层依赖实现。',
};
const otherSkillImportFromCards = {
  // skills/cards 下向上一级 '../X' 即 skills 根下的武将/装备技能模块。
  regex: '(^|\\/)skills\\/(?!cards(?:\\/|$))|^\\.\\.\\/(?!cards(?:\\/|$))[^/]+$',
  message: '卡牌层(skills/cards)不得导入其它技能(武将/装备技能或 skills 根下模块):卡牌效果是 CardEffect 数据声明,只依赖 flows/core/util。',
};
// 同一规则(no-restricted-imports)的选项会被后匹配的配置对象整体替换:各层对象 files 互斥,
// 例外文件用 ignores 排除后单独建对象,且每个对象都自带 engineRuntimeDep 基础约束。
const engineBoundary = (files, patterns, ignores = []) => ({
  files,
  ...(ignores.length > 0 ? { ignores } : {}),
  rules: {
    'no-restricted-imports': ['error', { patterns: [engineRuntimeDep, ...patterns] }],
  },
});

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  stylistic.configs.customize({
    indent: 2,
    quotes: 'single',
    semi: true,
    jsx: true,
  }),
  {
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: import.meta.dirname,
        sourceType: 'module',
        ecmaVersion: 2024,
        globals: {
          console: 'readonly',
          process: 'readonly',
          Buffer: 'readonly',
          __dirname: 'readonly',
          __filename: 'readonly',
          module: 'readonly',
          require: 'readonly',
          global: 'readonly',
          window: 'readonly',
          document: 'readonly',
          fetch: 'readonly',
          setTimeout: 'readonly',
          clearTimeout: 'readonly',
          setInterval: 'readonly',
          clearInterval: 'readonly',
        },
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'off',
      // 类型感知规则(已配 parserOptions.project;此前只有类型服务没有类型规则)
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': 'error',
      '@typescript-eslint/prefer-optional-chain': 'error',
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'no-debugger': 'error',
      'prefer-const': 'error',
      'no-var': 'error',
      'prefer-arrow-callback': 'error',
      'prefer-template': 'error',
      'object-shorthand': 'error',
      'react-hooks/rules-of-hooks': 'error',
      // 警告清零后升级为 error:exhaustive-deps 的漏依赖直接产出陈旧闭包 bug
      'react-hooks/exhaustive-deps': 'error',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@stylistic/comma-dangle': ['error', 'always-multiline'],
      '@stylistic/object-curly-spacing': ['error', 'always'],
      '@stylistic/brace-style': 'off',
      '@stylistic/operator-linebreak': 'off',
      '@stylistic/arrow-parens': 'off',
      '@stylistic/multiline-ternary': 'off',
      '@stylistic/jsx-one-expression-per-line': 'off',
      'no-loop-func': 'error',
      'no-inner-declarations': 'error',
      'no-return-assign': 'error',
      'no-sequences': 'error',
      'no-unused-expressions': 'error',
    },
    settings: {
      react: { version: 'detect' },
    },
  },
  {
    files: ['tests/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  // ─── 导入边界(架构护栏) ───
  // 引擎是纯逻辑层,不得反向依赖 client/server/ai-mcp;客户端只允许 type-only 引用
  // 服务端协议(运行时共享数据放 src/shared);服务端不得依赖客户端 UI/资源/视图实现。
  {
    files: ['src/engine/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [engineRuntimeDep],
      }],
    },
  },
  // ─── 引擎分层边界(架构护栏,见 docs/architecture/引擎架构.md §9) ───
  // 依赖方向:types → core/atoms/rules → flows → view → skills → modes(组合根)。
  // 只编码当前已经成立的边:列出的 ignores 都是现存且有意的例外(逐行注明原因),
  // 新增反例应改设计而不是加例外。
  // 1) types:纯类型层(运行时模块全禁,一条 regex 已覆盖 core/atoms/flows/rules/view/skills/util/data/modes)
  engineBoundary(
    ['src/engine/types/**/*.ts'],
    [runtimeImportFromTypes],
    [
      'src/engine/types/state.ts', // 唯二跨层引用:RealClock(../core/clock) 与 GameMode 类型(../rules/types),单独回落三层约束
    ],
  ),
  engineBoundary(['src/engine/types/state.ts'], [heroSkillImport, flowsImport, viewImport]),
  // 2) core/atoms/rules:基础层,不得导入 flows 与 view,也不得导入任何 skills/*
  engineBoundary(
    ['src/engine/core/**/*.ts', 'src/engine/atoms/**/*.ts', 'src/engine/rules/**/*.ts'],
    [heroSkillImport, flowsImport, viewImport],
    [
      'src/engine/atoms/判定.ts', // bindJudgeCard:判定 atom 经 WeakMap 通道向 flows/judge 登记判定牌
      'src/engine/core/index.ts', // 门面薄包装:buildView 生成初始视图
      'src/engine/core/notify.ts', // 通知直接推给 view 投影层(pending/cardMapSync)
    ],
  ),
  // 2a) modes:组合根——游戏模式规则包实现(身份局/1v1)与 bootstrap(模式注册表/接口在 rules/)。
  //     允许装配 skills/*(系统规则/卡牌层)与 core/rules/flows/util/data;仍受 engineRuntimeDep 约束。
  //     view 也禁:组合根不直接投影视图(视图由门面 buildView / server 生成),现状零 import,保持单向。
  engineBoundary(['src/engine/modes/**/*.ts'], [viewImport]),
  // 2b) 判定 atom 的 bindJudgeCard 通道:atoms 唯一允许引用 flows 的文件(仍不得导入武将技能/view)
  engineBoundary(['src/engine/atoms/判定.ts'], [heroSkillImport, viewImport]),
  // 2c) core 门面/通知:core 仅此两处允许引用 view(仍不得导入武将技能/flows)
  engineBoundary(['src/engine/core/index.ts', 'src/engine/core/notify.ts'], [heroSkillImport, flowsImport]),
  // 3) flows:通用编排,不得依赖任何 skills/*、view、data;CardEffect 查表用容器 flows/card-effect-registry.ts
  engineBoundary(['src/engine/flows/**/*.ts'], [heroSkillImport, viewImport, dataImport]),
  // 4) view/util/data:不得依赖任何 skills/*
  engineBoundary(
    ['src/engine/view/**/*.ts', 'src/engine/util/**/*.ts', 'src/engine/data/**/*.ts'],
    [heroSkillImport],
  ),
  // 5) skills/cards:卡牌层(CardEffect 数据声明 + 使用牌/打出牌技能模块),不得导入其它技能
  engineBoundary(['src/engine/skills/cards/**/*.ts'], [otherSkillImportFromCards]),
  {
    files: ['src/client/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['**/server/**', '**/ai-mcp/**'],
          allowTypeImports: true,
          message: '客户端只允许 type-only 引用服务端协议;运行时共享数据移到 src/shared。',
        }],
      }],
    },
  },
  {
    files: ['src/server/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: [
            '**/client/components/**',
            '**/client/hooks/**',
            '**/client/pages/**',
            '**/client/resources/**',
            '**/client/view/**',
            '**/client/replay/**',
            '**/client/skillActionRegistry',
          ],
          allowTypeImports: true,
          message: '服务端不得依赖客户端 UI/资源/视图实现;纯逻辑(如无头枚举)也应逐步下沉 shared。',
        }],
      }],
    },
  },
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', '*.min.js', '*.min.css', '.env*', 'eslint.config.mjs', 'prettier.config.mjs', 'vite.config.ts', 'vitest.config.ts', 'scripts/**', '.worktrees/**', 'playwright-report/**', '.playwright-mcp/**', '.sisyphus/**', 'plugin/mcp/**'],
  },
  // prettier 为格式权威;关闭 eslint 中所有与 prettier 冲突的格式规则
  eslintConfigPrettier,
];
