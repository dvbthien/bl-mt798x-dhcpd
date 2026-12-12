/* SPDX-License-Identifier: GPL-2.0 */

const UCONFIG_IMAGE_SIZE = 0x80000;

function uconfigSetMessage(message, isError) {
    const element = document.getElementById("uconfig_message");
    if (!element) return;
    element.style.display = message ? "block" : "none";
    element.textContent = message || "";
    element.classList.toggle("red", !!isError);
}

function uconfigPass(value) {
    return value ? t("uconfig.status.pass", "PASS") : t("uconfig.status.fail", "FAIL");
}

function uconfigFormat(key, fallback, value) {
    return t(key, fallback).replace("$1", value);
}

function uconfigStatusFact(label, value) {
    const fact = document.createElement("span");
    const state = document.createElement("span");
    fact.className = "uconfig-status-fact";
    fact.append(`${label}: `);
    state.className = `uconfig-status-state ${value ? "is-pass" : "is-fail"}`;
    state.textContent = uconfigPass(value);
    fact.append(state);
    return fact;
}

function uconfigRenderRow(elementId, label, facts) {
    const element = document.getElementById(elementId);
    if (!element) return;
    const title = document.createElement("strong");
    const values = document.createElement("span");
    title.className = "uconfig-status-title";
    title.textContent = label;
    values.className = "uconfig-status-facts";
    facts.forEach(([factLabel, value]) => values.append(uconfigStatusFact(factLabel, value)));
    element.replaceChildren(title, values);
}

function uconfigRenderSlot(elementId, label, slot) {
    if (!slot) return;
    uconfigRenderRow(elementId, label, [
        [t("uconfig.fact.identity", "Identity"), slot.identity_valid],
        [t("uconfig.fact.crc_a", "CRC A"), slot.crc?.[0]],
        [t("uconfig.fact.crc_b", "CRC B"), slot.crc?.[1]],
        [t("uconfig.fact.mirror", "Mirror"), slot.redundant],
        [t("uconfig.fact.country", "Country code"), slot.country_valid],
        [t("uconfig.fact.defaults", "Defaults"), slot.recovery_defaults],
    ]);
}

async function uconfigReadJson(response) {
    let body;
    try {
        body = await response.json();
    } catch (error) {
        throw new Error(uconfigFormat("uconfig.error.invalid_response", "Invalid response ($1)", response.status));
    }
    if (!response.ok || !body || !body.ok)
        throw new Error(body?.error || uconfigFormat("uconfig.error.http", "HTTP $1", response.status));
    return body;
}

async function uconfigRefresh() {
    const overall = document.getElementById("uconfig_overall");
    const consistency = document.getElementById("uconfig_consistency");
    overall && (overall.textContent = t("uconfig.status.verifying", "Verifying U-Config..."));
    uconfigSetMessage("", false);
    try {
        const response = await fetch("/uconfig/status", { method: "GET", cache: "no-store" });
        const status = await uconfigReadJson(response);
        overall && (overall.textContent = status.healthy ? t("uconfig.status.healthy", "Overall status: HEALTHY") :
            `${t("uconfig.status.attention", "Overall status: ATTENTION")} (${status.recommendation})`);
        uconfigRenderSlot("uconfig_active", t("uconfig.slot.active", "Active slot"), status.active);
        uconfigRenderSlot("uconfig_recovery", t("uconfig.slot.recovery", "Recovery slot"), status.recovery);
        if (consistency) {
            uconfigRenderRow("uconfig_consistency", t("uconfig.slot.consistency", "Cross-slot"), [
                [t("uconfig.fact.consistent", "Consistent"), status.copies_identical],
                [t("uconfig.fact.values", "Values"), true],
            ]);
        }
    } catch (error) {
        overall && (overall.textContent = t("uconfig.status.unavailable", "Overall status: UNAVAILABLE"));
        uconfigSetMessage(error?.message || String(error), true);
    }
}

async function uconfigProvision() {
    if (!confirm(t("uconfig.confirm.provision", "Provision or repair Keenetic U-Config? Existing valid identity values will be preserved.")))
        return;
    const form = new FormData();
    form.append("confirm", "PROVISION");
    uconfigSetMessage(t("uconfig.status.provisioning", "Provisioning / repairing. Do not power off..."), false);
    try {
        const response = await fetch("/uconfig/action", { method: "POST", body: form });
        const result = await uconfigReadJson(response);
        uconfigSetMessage(uconfigFormat("uconfig.status.provisioned", "Completed: $1. Values were not displayed.", result.action), false);
        await uconfigRefresh();
    } catch (error) {
        uconfigSetMessage(error?.message || String(error), true);
    }
}

async function uconfigBackup(slot) {
    const form = new FormData();
    form.append("slot", slot);
    const slotName = slot === "active" ? t("uconfig.slot.active", "Active slot") :
        t("uconfig.slot.recovery", "Recovery slot");
    uconfigSetMessage(uconfigFormat("uconfig.status.preparing_backup", "Preparing private $1 backup...", slotName), false);
    try {
        const response = await fetch("/uconfig/backup", { method: "POST", body: form });
        if (!response.ok) throw new Error(uconfigFormat("uconfig.error.backup_failed", "Backup failed (HTTP $1)", response.status));
        const blob = await response.blob();
        if (blob.size !== UCONFIG_IMAGE_SIZE)
            throw new Error(uconfigFormat("uconfig.error.backup_size", "Backup size mismatch: $1", blob.size));
        const disposition = response.headers.get("Content-Disposition");
        const filename = parseFilenameFromDisposition(disposition) ||
            (slot === "active" ? "NR3053_UConfig_active.bin" : "NR3053_UConfig_res.bin");
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(link.href);
        uconfigSetMessage(uconfigFormat("uconfig.status.backup_saved", "Private backup saved: $1", filename), false);
    } catch (error) {
        uconfigSetMessage(error?.message || String(error), true);
    }
}

async function uconfigRestore() {
    const input = document.getElementById("uconfig_file");
    const file = input?.files?.[0];
    if (!file) {
        uconfigSetMessage(t("uconfig.error.no_file", "Select a U-Config backup first."), true);
        return;
    }
    if (file.size !== UCONFIG_IMAGE_SIZE) {
        uconfigSetMessage(uconfigFormat("uconfig.error.invalid_size", "Invalid size: $1; expected 524288.", file.size), true);
        return;
    }
    if (!confirm(t("uconfig.confirm.restore", "Validate this device-specific backup and restore BOTH U-Config slots? Do not power off.")))
        return;
    const form = new FormData();
    form.append("confirm", "RESTORE");
    form.append("uconfig", file);
    uconfigSetMessage(t("uconfig.status.restoring", "Validating and restoring both slots. Do not power off..."), false);
    try {
        const response = await fetch("/uconfig/restore", { method: "POST", body: form });
        const result = await uconfigReadJson(response);
        uconfigSetMessage(uconfigFormat("uconfig.status.restored", "Completed: $1. Post-write verification passed.", result.action), false);
        await uconfigRefresh();
    } catch (error) {
        uconfigSetMessage(error?.message || String(error), true);
    }
}

function uconfigInit() {
    window.uconfigRefresh = uconfigRefresh;
    window.uconfigProvision = uconfigProvision;
    window.uconfigBackup = uconfigBackup;
    window.uconfigRestore = uconfigRestore;
    uconfigRefresh();
    uconfigLoadCurrent();
}

async function uconfigSet(event) {
    event.preventDefault();
    const key = uconfigSelectedKey();
    const input = document.getElementById("uconfig_value");
    const value = input.value;
    const button = document.getElementById("uconfig_set");
    if (!/^[A-Za-z0-9_.-]+$/.test(key) || key === "ctrlsum" || !value ||
        !/^[\x20-\x7e]+$/.test(value) ||
        (key === "country" && !/^[A-Z]{2}$/.test(value))) {
        uconfigSetMessage(t("uconfig.edit.invalid", "Invalid key or value. country requires two uppercase letters; ctrlsum is automatic."), true);
        return;
    }
    if (!confirm(t("uconfig.edit.confirm", "Write this field to the active U-Config slot only? Do not power off.")))
        return;
    button.disabled = true;
    const form = new FormData();
    form.append("confirm", "SET");
    form.append("key", key);
    form.append("value", value);
    try {
        uconfigSetMessage(t("uconfig.edit.saving", "Writing and verifying the active slot. Do not power off..."), false);
        const response = await fetch("/uconfig/set", { method: "POST", body: form });
        await uconfigReadJson(response);
        input.value = "";
        await uconfigRefresh();
        await uconfigLoadCurrent();
        uconfigSetMessage(t("uconfig.edit.saved", "Field saved. Active slot verified; recovery preserved."), false);
    } catch (error) {
        uconfigSetMessage(error?.message || String(error), true);
    } finally {
        button.disabled = false;
    }
}

let uconfigCurrentRequest = 0;
let uconfigCurrentTimer;

function uconfigKeyChanged() {
    ++uconfigCurrentRequest;
    clearTimeout(uconfigCurrentTimer);
    document.getElementById("uconfig_current").value = "";
    document.getElementById("uconfig_current_status").textContent = "";
    document.getElementById("uconfig_value").value = "";
    uconfigCurrentTimer = setTimeout(uconfigLoadCurrent, 300);
}

async function uconfigLoadCurrent() {
    clearTimeout(uconfigCurrentTimer);
    const request = ++uconfigCurrentRequest;
    const key = uconfigSelectedKey();
    const current = document.getElementById("uconfig_current");
    const status = document.getElementById("uconfig_current_status");
    current.value = "";
    status.textContent = "";
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) return;
    status.textContent = t("uconfig.edit.loading", "Reading current value...");
    const form = new FormData();
    form.append("key", key);
    try {
        const response = await fetch("/uconfig/get", { method: "POST", body: form, cache: "no-store" });
        const result = await uconfigReadJson(response);
        if (request !== uconfigCurrentRequest) return;
        current.value = result.found ? result.value : "";
        status.textContent = !result.found ? t("uconfig.edit.missing", "Key not present; saving will add it.") :
            result.slot === "recovery" ? t("uconfig.edit.from_recovery", "Read from recovery; active identity is invalid.") : "";
    } catch (error) {
        if (request !== uconfigCurrentRequest) return;
        status.textContent = t("uconfig.edit.read_failed", "Cannot read current value. Check U-Config status.");
    }
}

function uconfigSelectedKey() {
    const selected = document.getElementById("uconfig_key").value;
    return selected === "__custom__" ? document.getElementById("uconfig_custom_key").value.trim() : selected;
}

function uconfigSelectKey() {
    const custom = document.getElementById("uconfig_custom_key");
    const isCustom = document.getElementById("uconfig_key").value === "__custom__";
    custom.hidden = !isCustom;
    custom.disabled = !isCustom;
    custom.required = isCustom;
    custom.value = "";
    uconfigKeyChanged();
    if (isCustom) custom.focus();
}
