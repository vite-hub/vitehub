<template>
  <div class="flex w-full max-w-sm flex-col gap-6">
    <Message>
      <MessageAvatar>
        <img class="size-8 rounded-full" src="/vitehub-mark.png" alt="Agent" />
      </MessageAvatar>
      <MessageContent>
        <Bubble variant="soft">
          <BubbleContent>The build failed during dependency installation.</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
    <Message align="end">
      <MessageAvatar>
        <img class="size-8 rounded-full" src="/github-org-avatar.png" alt="You" />
      </MessageAvatar>
      <MessageContent>
        <Bubble>
          <BubbleContent>Can you share the exact error?</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
    <Message>
      <MessageAvatar>
        <img class="size-8 rounded-full" src="/vitehub-mark.png" alt="Agent" />
      </MessageAvatar>
      <MessageContent>
        <BubbleGroup>
          <Bubble variant="soft">
            <BubbleContent>Here is the error from the logs.</BubbleContent>
          </Bubble>
          <Bubble variant="soft">
            <BubbleContent>
              ERR_PNPM_OUTDATED_LOCKFILE: Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with package.json.
            </BubbleContent>
          </Bubble>
        </BubbleGroup>
      </MessageContent>
    </Message>
  </div>
</template>
