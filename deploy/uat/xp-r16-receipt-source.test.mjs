import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
const launcher=readFileSync(new URL('./xp-disposable-positive-native.sh',import.meta.url),'utf8');
const wrapper=readFileSync(new URL('./ci-disposable-xp-r16.sh',import.meta.url),'utf8');
test('signed path owns child scratch, installs cleanup before running tools, emits explicit TAP',()=>{
 assert.match(launcher,/if \[\[ \$mode == --podman && \$signed_only == true \]\]; then\n  mkdir -m 700 "\$tmp\/tool-temp"\n  export TMPDIR="\$tmp\/tool-temp"\nfi/);
 assert.ok(launcher.indexOf('trap cleanup EXIT')<launcher.indexOf('export TMPDIR="$tmp/tool-temp"'));
 assert.ok(launcher.indexOf('export TMPDIR="$tmp/tool-temp"')<launcher.indexOf('podman info >/dev/null'));
 assert.match(launcher,/rm -rf -- "\$tmp"/);
 assert.match(launcher,/node --test --test-reporter=tap dist\/authorization\/xp-authority-transaction.spec.js dist\/authorization\/xp-root-binding.spec.js\n    node --test --test-reporter=tap dist\/inventory\/xp-disposable-positive.integration.spec.js/);
 assert.match(wrapper,/\[\[ "\$containers" == 0 && "\$files" == 0 \]\] \|\| die ERP_R16_XP_CLEANUP_HOLD/);
 assert.match(wrapper,/p==2&&f==2&&c==2&&s==2&&t==2&&!bad/);
});
