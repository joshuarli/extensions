export async function notifyXThreadArchive(
  title: string,
  message: string,
): Promise<void> {
  try {
    await chrome.notifications.create(`x-thread-${Date.now()}`, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/128.png"),
      title,
      message,
      priority: 1,
    });
  } catch {
    // Notifications may be disabled or unavailable.
  }
}