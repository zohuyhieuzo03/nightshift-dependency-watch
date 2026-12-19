# Morning report 2026-12-19

## Upgraded (PRs to review)
- dayjs 1.10.4 -> 1.11.23 (minor): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/7
- lodash 4.17.20 -> 4.18.1 (minor): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/8
- semver 7.3.5 -> 7.8.6 (minor): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/9
- chalk 4.1.2 -> 6.0.1 (major): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/10
- express 4.18.2 -> 5.3.0 (major): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/11
- uuid 8.3.2 -> 14.0.3 (major): https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/12

## Needs a human
- mime 1.6.0 -> 4.1.2 (major): needs a human, tests still failing after 2 Tirion attempt(s)

  ```
  ...SSERTION]: Expected values to be strictly equal:
    
    500 !== 200
    
        at TestContext.<anonymous> (file:///Users/hieu.h.nguyen/dev/nightshift-dependency-watch/work/target/test/app.test.js:69:10)
        at process.processTicksAndRejections (node:internal/process/task_queues:104:5)
        at async Test.run (node:internal/test_runner/test:1409:7)
        at async Test.processPendingSubtests (node:internal/test_runner/test:974:7) {
      generatedMessage: true,
      code: 'ERR_ASSERTION',
      actual: 500,
      expected: 200,
      operator: 'strictEqual',
      diff: 'simple'
    }
  
  Command failed: npm test
  ```

## Waiting for a later night
- nothing

## Open PRs with failing checks
- nothing

## SonarQube
- Main branch: quality gate OK, 1 open issue (1 MINOR)
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/7: quality gate OK
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/8: quality gate OK
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/9: quality gate OK
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/10: quality gate OK
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/11: quality gate OK
- https://github.com/zohuyhieuzo03/nightshift-sandbox-app/pull/12: quality gate OK

## Notes
- nothing
