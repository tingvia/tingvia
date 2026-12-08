async function openTingvia() {
  const response = await fetch("port.txt", { cache: "no-store" });
  if (!response.ok) throw new Error("Port unavailable");

  const port = Number((await response.text()).trim());
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Invalid port");
  }

  const address = new URL("http://" + window.location.hostname);
  address.port = String(port);
  address.pathname = "/admin/";
  window.location.replace(address.href);
}

openTingvia().catch(() => {
  document.getElementById("status").textContent =
    "Tingvia’s address is unavailable. Check that the package is running in Package Center.";
});
