<!--
  提 PR 前请先看 CONTRIBUTING 的「Contributor Workflow: Issue → Claim → PR」。
  下面第一条（Closes / Fixes）是默认要求：合并这个 PR 时，关联的 Issue 会被自动关闭。
  只有纯文档、纯 typo 这类不需要 Issue 的改动才留空并写明理由；
  确实要故意保留 Issue 开启的（比如修复只覆盖了一部分场景），也在这行下方写明原因。
-->

## 关联 Issue

Closes #

<!--
  写法：GitHub 认 close / fix / resolve 的单数、过去式与三单形式（大小写不敏感，
  必须紧跟 #编号）。本仓库统一写 `Closes #123` 或 `Fixes #123`，好在 PR 列表里一眼认出来。
  一个 PR 只对一个 Issue（见 CONTRIBUTING「One PR per Issue」），所以这行通常只有一条。
  要引用相关但不该关的 Issue，用「见 #123」，它不会关任何东西。
  不要写「修复 #123」——这类散文不关 Issue。
-->

## 改了什么

<!-- 一两句说清动机与做法。不是复述 diff，是说明「为什么这么改」。 -->

## 验证

<!-- 跑了什么、看到了什么。测试数变化（N → M）、覆盖率、手动复现步骤都写在这里。 -->
