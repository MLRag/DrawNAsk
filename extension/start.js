/* Start the page after all its parts are loaded. */
(async () => {
  await loadSessions(); loadSettings();
  const { lastRun } = await chrome.storage.local.get('lastRun');
  if (lastRun && !log) showLog(lastRun);
})();
