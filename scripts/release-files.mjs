import { join, resolve } from 'node:path'
import { root } from '../src/common.mjs'

// Keep the 1.0.0 acceptance kit intact while the milestone is in development.
export const releaseDirectory = version => resolve(process.env.SPM_DIST_DIR || join(root,'dist',version+'-m5'))
export const onboardingResources=[
  'bin/super-pokemon.mjs','src/runtime.mjs','src/demo.mjs','src/desktop.mjs','src/app.mjs',
  'src/onboarding.mjs','src/practice.mjs','src/jobs.mjs','src/spaces.mjs','src/login.mjs',
  'src/tools.mjs','src/tool-codex.mjs','src/tool-install.mjs','src/tool-registry.mjs','web/tools.js',
  'web/index.html','web/app.js','web/onboarding.js','web/practice.js','web/onboarding.css',
  'src/discovery.mjs','src/discovery-sources.mjs','src/discovery-protocol.mjs','src/discovery-candidates.mjs',
  'src/discovery-files.mjs','src/discovery-worker.mjs','src/discovery-claude.mjs','src/discovery-local-headers.mjs',
  'src/discovery-index.mjs','src/discovery-headers.mjs','src/discovery-targets.mjs','src/discovery-remote.mjs',
  'src/discovery-scan.sh',
  'src/project-files.mjs','src/project-match.mjs','src/router.mjs','web/discovery.js','web/discovery-view.js','web/discovery.css',
  'src/harness-policy.mjs','src/harness-capabilities.mjs','src/harness-selection.mjs','src/task-transfer.mjs','web/harness.js',
  'src/task-flow.mjs','src/evidence.mjs','src/memory.mjs','web/task.js','web/result.js','web/task.css',
  'src/progress.mjs','src/progress-schema.mjs','src/progress-time.mjs','src/progress-activity.mjs',
  'src/progress-evidence.mjs','src/progress-workflows.mjs','src/progress-report.mjs','src/progress-reader.mjs',
  'src/progress-git.mjs','src/progress-git-worker.mjs','src/progress-tips.mjs','src/progress-demo.mjs','src/collaboration.mjs',
  'web/progress.js','web/progress.css','web/collaboration.js',
]
export const onboardingGuides=[
  'examples/移动端/README.md','examples/移动端/Package.swift',
  'examples/移动端/Sources/Network/ImageLoader.swift','examples/移动端/Checks/main.swift',
  'docs/onboarding-roadmap.md','docs/onboarding.md','docs/verification-m1.md',
  'docs/harness-selection.md','docs/verification-m2a.md',
  ...['sources','mixed','ssh-docker','zcode'].map(name=>'docs/screens/discovery-'+name+'.png'),
  'docs/project-discovery.md','docs/discovery-guide.md','docs/verification-m2b.md',
  'docs/p0-review-m4.md','docs/m4-design.md','docs/harness-capabilities.md','docs/harness-guide.md','docs/verification-m4.md',
  'docs/m5-design.md','docs/progress-guide.md','docs/verification-m5.md','examples/m5-collaboration.md',
  'examples/m5-orders/verification.json',
  ...['backend','console','mobile'].flatMap(project=>['order.json','order.mjs','check-order.mjs']
    .map(file=>'examples/m5-orders/'+project+'/'+file)),
  'docs/screens/pet-m5-verify.png',
  ...['home','cold','cold-small','git-small','query-small','overview','overview-small','picker-small',
    'evidence-small','check-small','continue-small','report','share-small','scope','contract-plan','excerpt',
    'grants-small','comparison','delivery-plan','final-proof','final-small','practice-start','practice-comparison'].map(name=>'docs/screens/m5-'+name+'.png'),
  'docs/first-task.md','docs/verification-m3.md','docs/screens/pet-m3-result.png',
  ...['before-m1-welcome-small','before-m3-no-tools','before-m3-preview','before-m3-failure-small',
    'after-welcome','after-welcome-small','after-preview','after-failure-small','after-no-tools','after-docs-small',
    'add-local','changes-small','restriction',
    'single','choice','compare','capabilities','trace','transfer','review','history','history-small','long-small',
    'policy-small','policy','fixed','fallback','dialog','session-choice','session','turn','reuse-small']
    .map(name=>'docs/screens/m4-'+name+'.png'),
  ...['clarify-small','describe-small','docs-small','draft-small','evidence','evidence-small','failure-small','followup-small',
    'ideas','knowledge-small','long-small','manage-knowledge','materials','new-user-second','no-tools','practice',
    'preview','recall-source','recall','recheck','repair-small','result','running','second',
    'source-only-small','stale','test-record-small','welcome'].map(name=>'docs/screens/m3-'+name+'.png'),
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
