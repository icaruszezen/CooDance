---
name: coodance-video-producer
description: Orchestrate CooDance v2 modular card-based multi-pipeline video projects (Script, TTS, AI Media, Storyboard & Remotion Render) via MCP pipeline tools.
---

# CooDance v2 Modular Video Pipeline Producer Guide

CooDance v2 is a **Dify-style modular DAG video production engine** where each project (`<workspace>/<slug>/`) holds a shared `assets/` library, shared `cache/tts/`, a unified Git repository, and **multiple independent or cross-referencing pipelines** under `pipelines/<pipelineId>/`.

## 8 Unified Pipeline MCP Tools

1. `coodance_manage_project` — `list | get | init | demo | delete` (can specify `templateId`: `classic-code-as-video`, `ai-topic-to-video`, `blank`, or any custom template).
2. `coodance_manage_templates` — `list_modules | list | get | save | import_dsl | delete` to discover all 14 atomic node definitions, official/custom templates, and JSON DSL.
3. `coodance_manage_pipeline` — `list | get | create | update | validate | duplicate | export_dsl | delete` to orchestrate multiple DAG pipelines inside one project (with cycle & cross-pipeline cycle checks).
4. `coodance_run_pipeline` — `run | resume | cancel` asynchronously in `full`, `single-node`, or `from-node` mode, and resume paused `waiting_review` human-in-the-loop breakpoints.
5. `coodance_get_run_status` — Poll run progress, per-node outputs, timings, logs, paused review state, and output MP4 path.
6. `coodance_edit_pipeline_artifact` — `read_script | write_script | validate_edit_plan | write_edit_plan` with strict schema/timeline/asset validation gate and pre-write Git snapshots.
7. `coodance_manage_assets` — `inspect | import | enrich_logo | enrich_lottie | enrich_sfx | search_logos` on the project-level shared `assets/` library.
8. `coodance_manage_snapshot` — `list | create | diff | restore` project-wide Git snapshots.

## Recommended Agent Workflow

1. **Inspect catalog & projects**: Read `coodance://catalog/modules-and-templates` or call `coodance_manage_templates(action="list")`.
2. **Initialize or select a project**: Call `coodance_manage_project(action="init", slug=..., templateId="classic-code-as-video")` or instantiate additional pipelines inside the same project using `coodance_manage_pipeline(action="create", projectSlug=..., templateId="ai-topic-to-video")`.
3. **Prepare assets & script**: Import external screenshots/recordings/AI visuals via `coodance_manage_assets`, or let `script.ai-gen` / `media.ai-image` / `control.iterator` generate them automatically.
4. **Run & monitor**: Call `coodance_run_pipeline(action="run", projectSlug=..., pipelineId=...)`, then poll `coodance_get_run_status`. If a node pauses at a `waiting_review` breakpoint, inspect or refine `edit_plan.json` via `coodance_edit_pipeline_artifact`, then call `coodance_run_pipeline(action="resume", ...)`.
5. **Cross-pipeline reuse**: Reference another pipeline's latest outputs in the same project using `{{pipeline.<otherPipelineId>.<outputKey>}}` (e.g. `{{pipeline.default.script}}` to build a 9:16 vertical teaser pipeline from the 16:9 master script).
