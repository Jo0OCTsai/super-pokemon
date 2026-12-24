import { join, resolve } from 'node:path'
import { root } from '../src/common.mjs'

// Keep the 1.0.0 acceptance kit intact while the milestone is in development.
export const releaseDirectory = version => resolve(process.env.SPM_DIST_DIR || join(root,'dist',version+'-m2b'))
export const onboardingResources=[
  'bin/super-pokemon.mjs','src/runtime.mjs','src/demo.mjs','src/desktop.mjs','src/app.mjs',
  'src/onboarding.mjs','src/practice.mjs','src/jobs.mjs','src/spaces.mjs','src/login.mjs',
  'src/tools.mjs','src/tool-codex.mjs','src/tool-install.mjs','src/tool-registry.mjs','web/tools.js',
  'web/index.html','web/app.js','web/onboarding.js','web/practice.js','web/onboarding.css',
  'src/discovery.mjs','src/discovery-sources.mjs','src/discovery-protocol.mjs','src/discovery-candidates.mjs',
  'src/discovery-files.mjs','src/discovery-worker.mjs','src/discovery-claude.mjs','src/discovery-pi.mjs',
  'src/project-files.mjs','src/router.mjs','web/discovery.js','web/discovery-view.js','web/discovery.css',
]
export const onboardingGuides=[
  'docs/onboarding-roadmap.md','docs/onboarding.md','docs/verification-m1.md',
  'docs/harness-selection.md','docs/verification-m2a.md',
  'docs/project-discovery.md','docs/discovery-guide.md','docs/verification-m2b.md',
  ...['welcome','sources','sources-small','manual-small','decline','codex','multiple','selected-small','existing-small',
    'unavailable-small','scan-small','scroll-small','review','review-small','retry-small','task','clarify-small',
    'preview','preview-small','approval','home','home-small'].map(name=>'docs/screens/m2b-'+name+'.png'),
  ...['workbench','tools','official','restart','account','maintenance','response','draft','session'].map(name=>'docs/screens/m2a-'+name+'.png'),
  ...['welcome','evidence','permission-small','diff-small','draft-small'].map(name=>'docs/screens/m1-'+name+'.png'),
]

export const missionResources=[
  'src/missions.mjs','src/mission-cli.mjs','src/mission-schema.mjs','src/mission-ledger.mjs','src/mission-planner.mjs',
  'src/mission-view.mjs','src/mission-report.mjs','src/mission-quality.mjs','src/mission-demo.mjs',
  'src/mission-comparison.mjs','src/mission-proposals.mjs','src/mission-recovery.mjs','src/workflows.mjs',
  'src/workflow-targets.mjs','src/workflow-engine.mjs','src/workflow-effects.mjs','src/workflow-templates.mjs',
  'src/runner-handoffs.mjs','src/handoffs.mjs','src/handoff-receiver.mjs','src/handoff-files.mjs',
  'web/missions.css','web/missions.js','web/mission-editor.js','web/mission-history.js',
]
export const missionGuides=[
  'CHANGELOG.md','docs/missions.md','docs/workflows.md','docs/handoffs.md','docs/verification-1.0.0.md',
  'docs/superagent-design.md','docs/upgrade-1.0.0.md','examples/mission.json','examples/workflow.json','examples/mission-config.json',
  'examples/runner-handoff.json','docs/screens/mission-parallel.png','docs/screens/mission-compare.png',
  'docs/screens/mission-handoff.png','docs/screens/mission-report.png',
]
