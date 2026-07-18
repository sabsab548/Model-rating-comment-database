// Model Notes & Ratings — a SillyTavern extension
//
// Lets you rate/annotate individual AI responses, tags each model with
// free-form labels, and pulls live OpenRouter pricing (input/output split)
// into a dashboard that aggregates everything per model.
//
// KNOWN ASSUMPTION TO VERIFY (v1): we read the generating model from
// `message.extra.model` (ST stores this for Chat Completion generations,
// OpenRouter included). If your build stores it under a different key,
// open the browser console after generating a message and run:
//   console.log(JSON.stringify(SillyTavern.getContext().chat.at(-1).extra))
// and adjust MODEL_FIELD_CANDIDATES below accordingly.

import { extension_settings, getContext } from "../../../extensions.js";
import {
    saveSettingsDebounced,
    eventSource,
    event_types,
} from "../../../../script.js";
import { callGenericPopup, POPUP_TYPE } from "../../../popup.js";

const MODULE_NAME = "model-notes-ratings";
const MODEL_FIELD_CANDIDATES = ["model", "api_model", "chat_completion_model"];

// ---------- settings scaffolding ----------

function ensureSettings() {
    if (!extension_settings[MODULE_NAME]) {
        extension_settings[MODULE_NAME] = {};
    }
    const s = extension_settings[MODULE_NAME];
    if (!s.models) s.models = {}; // modelId -> { tags: [], pricing: {}, reviews: [] }
    if (!s.pricingUpdatedAt) s.pricingUpdatedAt = null;
    return s;
}

function ensureModel(modelId) {
    const s = ensureSettings();
    if (!s.models[modelId]) {
        s.models[modelId] = {
            tags: [],
            pricing: { input: null, output: null, currency: "USD", per: 1000000 },
            reviews: [],
        };
    }
    return s.models[modelId];
}

function persist() {
    saveSettingsDebounced();
}

// ---------- reading model off a message ----------

function getModelForMessage(mesId) {
    const context = getContext();
    const mes = context.chat?.[mesId];
    if (!mes) return null;

    const extra = mes.extra || {};
    for (const key of MODEL_FIELD_CANDIDATES) {
        if (extra[key]) return String(extra[key]);
    }
    return null;
}

function getFallbackCurrentModel() {
    // Best-effort read of whatever model is currently selected in the UI,
    // used only when a message has no stored model (e.g. very old messages).
    const el = document.getElementById("model_openrouter_select");
    if (el && el.value) return el.value;
    return null;
}

// ---------- UI: per-message button ----------

const BUTTON_CLASS = "mnr-rate-button";

function buildButtonHtml() {
    return `<div class="mes_button ${BUTTON_CLASS}" title="Rate / note this response"><i class="fa-solid fa-star"></i></div>`;
}

function addButtonToMessage(mesId) {
    const context = getContext();
    const mes = context.chat?.[mesId];
    if (!mes || mes.is_user || mes.is_system) return;

    const $mes = jQuery(`#chat .mes[mesid="${mesId}"]`);
    if (!$mes.length) return;
    const $extraButtons = $mes.find(".extraMesButtons");
    if (!$extraButtons.length) return;
    if ($extraButtons.find(`.${BUTTON_CLASS}`).length) return; // already added

    const $btn = jQuery(buildButtonHtml());
    $btn.on("click", () => openRatingPopup(mesId));
    $extraButtons.prepend($btn);
}

function scanAllMessages() {
    const context = getContext();
    if (!context.chat) return;
    context.chat.forEach((_, idx) => addButtonToMessage(idx));
}

// ---------- rating popup ----------

async function openRatingPopup(mesId) {
    const context = getContext();
    const mes = context.chat?.[mesId];
    if (!mes) return;

    let modelId = getModelForMessage(mesId);
    let usedFallback = false;
    if (!modelId) {
        modelId = getFallbackCurrentModel();
        usedFallback = true;
    }
    if (!modelId) {
        modelId = "unknown-model";
        usedFallback = true;
    }

    const preview = (mes.mes || "").slice(0, 300);

    const warning = usedFallback
        ? `<div class="mnr-warning">Couldn't find a stored model for this message — using the currently selected model (<b>${escapeHtml(modelId)}</b>) as a best guess. If that's wrong, edit it below.</div>`
        : "";

    const html = `
    <div class="mnr-popup">
        <h3>Rate this response</h3>
        ${warning}
        <label class="mnr-label">Model</label>
        <input type="text" id="mnr-model-input" class="text_pole" value="${escapeHtml(modelId)}" />

        <label class="mnr-label">Rating</label>
        <div id="mnr-star-picker" class="mnr-star-picker">
            ${[1, 2, 3, 4, 5].map(n => `<i class="fa-star ${n <= 0 ? 'fa-solid' : 'fa-regular'}" data-value="${n}"></i>`).join("")}
        </div>

        <label class="mnr-label">Note</label>
        <textarea id="mnr-note-input" class="text_pole mnr-note" rows="4" placeholder="e.g. witty and fresh, great pacing, kept character voice"></textarea>

        <div class="mnr-preview">
            <label class="mnr-label">Message preview</label>
            <div class="mnr-preview-text">${escapeHtml(preview)}${mes.mes && mes.mes.length > 300 ? "…" : ""}</div>
        </div>
    </div>`;

    const $wrapper = jQuery(html);
    let rating = 0;
    const $stars = $wrapper.find("#mnr-star-picker i");
    $stars.on("click", function () {
        rating = Number(jQuery(this).data("value"));
        $stars.each(function () {
            const v = Number(jQuery(this).data("value"));
            jQuery(this).toggleClass("fa-solid", v <= rating).toggleClass("fa-regular", v > rating);
        });
    });

    const confirmed = await callGenericPopup($wrapper, POPUP_TYPE.CONFIRM, "", {
        okButton: "Save",
        cancelButton: "Cancel",
        wide: false,
    });

    if (!confirmed) return;

    const finalModelId = jQuery("#mnr-model-input").val()?.trim() || modelId;
    const note = jQuery("#mnr-note-input").val()?.trim() || "";

    if (!rating && !note) return; // nothing to save

    saveReview(finalModelId, {
        rating: rating || null,
        note,
        mesId,
        swipeId: mes.swipe_id ?? 0,
        chatId: context.chatId ?? null,
        characterName: context.name2 ?? context.groupName ?? null,
        isGroup: !!context.groupId,
        groupId: context.groupId ?? null,
        avatar: context.characterId != null ? context.characters?.[context.characterId]?.avatar : null,
        preview: preview.slice(0, 120),
        date: new Date().toISOString(),
    });

    toastr?.success?.("Saved rating & note.");
}

function saveReview(modelId, review) {
    const model = ensureModel(modelId);
    review.id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    model.reviews.push(review);
    persist();
}

// ---------- pricing (OpenRouter) ----------

let openRouterModelCache = null;

async function fetchOpenRouterModels() {
    const res = await fetch("https://openrouter.ai/api/v1/models");
    if (!res.ok) throw new Error(`OpenRouter models fetch failed: ${res.status}`);
    const data = await res.json();
    return data?.data ?? [];
}

async function refreshAllPricing() {
    const s = ensureSettings();
    const list = await fetchOpenRouterModels();
    openRouterModelCache = list;

    let matched = 0;
    for (const modelId of Object.keys(s.models)) {
        const found = list.find(m => m.id === modelId);
        if (found?.pricing) {
            // OpenRouter reports price per single token in USD as a string.
            const promptPrice = parseFloat(found.pricing.prompt);
            const completionPrice = parseFloat(found.pricing.completion);
            s.models[modelId].pricing = {
                input: Number.isFinite(promptPrice) ? promptPrice * 1_000_000 : null,
                output: Number.isFinite(completionPrice) ? completionPrice * 1_000_000 : null,
                currency: "USD",
                per: 1_000_000,
            };
            matched++;
        }
    }
    s.pricingUpdatedAt = new Date().toISOString();
    persist();
    return { total: Object.keys(s.models).length, matched };
}

// ---------- dashboard ----------

function averageRating(model) {
    const rated = model.reviews.filter(r => typeof r.rating === "number" && r.rating > 0);
    if (!rated.length) return null;
    return rated.reduce((sum, r) => sum + r.rating, 0) / rated.length;
}

function formatPrice(v) {
    if (v === null || v === undefined || Number.isNaN(v)) return "—";
    return `$${v.toFixed(2)}/M`;
}

function escapeHtml(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderDashboardHtml() {
    const s = ensureSettings();
    const modelIds = Object.keys(s.models).sort((a, b) => {
        const avgA = averageRating(s.models[a]) ?? -1;
        const avgB = averageRating(s.models[b]) ?? -1;
        return avgB - avgA;
    });

    const rows = modelIds.map(id => {
        const model = s.models[id];
        const avg = averageRating(model);
        const tagsHtml = (model.tags || [])
            .map(t => `<span class="mnr-tag">${escapeHtml(t)}<i class="fa-solid fa-xmark mnr-tag-remove" data-model="${escapeHtml(id)}" data-tag="${escapeHtml(t)}"></i></span>`)
            .join(" ");

        const reviewsHtml = model.reviews
            .slice()
            .sort((a, b) => new Date(b.date) - new Date(a.date))
            .map(r => `
                <div class="mnr-review">
                    <div class="mnr-review-head">
                        <span class="mnr-review-rating">${r.rating ? "★".repeat(r.rating) + "☆".repeat(5 - r.rating) : "no rating"}</span>
                        <span class="mnr-review-date">${new Date(r.date).toLocaleString()}</span>
                    </div>
                    ${r.note ? `<div class="mnr-review-note">${escapeHtml(r.note)}</div>` : ""}
                    <div class="mnr-review-meta">
                        ${escapeHtml(r.characterName || "unknown chat")} · msg #${r.mesId}${r.swipeId ? `, swipe ${r.swipeId}` : ""}
                        <span class="mnr-review-preview">"${escapeHtml(r.preview)}${r.preview?.length >= 120 ? "…" : ""}"</span>
                        <button class="menu_button mnr-goto" data-chatid="${escapeHtml(r.chatId || "")}" data-mesid="${r.mesId}" data-char="${escapeHtml(r.characterName || "")}">
                            Go to message
                        </button>
                    </div>
                </div>`)
            .join("") || `<div class="mnr-empty">No reviews yet.</div>`;

        return `
        <div class="mnr-model-card" data-model="${escapeHtml(id)}">
            <div class="mnr-model-head">
                <div class="mnr-model-name">${escapeHtml(id)}</div>
                <div class="mnr-model-avg">${avg !== null ? `★ ${avg.toFixed(2)} (${model.reviews.filter(r => r.rating).length})` : "no ratings yet"}</div>
            </div>
            <div class="mnr-model-pricing">
                In: ${formatPrice(model.pricing?.input)} &nbsp;·&nbsp; Out: ${formatPrice(model.pricing?.output)}
            </div>
            <div class="mnr-model-tags">
                ${tagsHtml}
                <input type="text" class="mnr-tag-input" data-model="${escapeHtml(id)}" placeholder="+ add tag, Enter" />
            </div>
            <details class="mnr-reviews-toggle">
                <summary>${model.reviews.length} review${model.reviews.length === 1 ? "" : "s"}</summary>
                ${reviewsHtml}
            </details>
        </div>`;
    }).join("") || `<div class="mnr-empty">No rated models yet. Click the ★ on any AI response to start.</div>`;

    const updatedLabel = s.pricingUpdatedAt
        ? `Pricing last refreshed ${new Date(s.pricingUpdatedAt).toLocaleString()}`
        : "Pricing not yet fetched.";

    return `
    <div class="mnr-dashboard">
        <div class="mnr-dashboard-toolbar">
            <button id="mnr-refresh-pricing" class="menu_button"><i class="fa-solid fa-arrows-rotate"></i> Refresh OpenRouter pricing</button>
            <span class="mnr-updated-label">${updatedLabel}</span>
        </div>
        <div class="mnr-model-list">${rows}</div>
    </div>`;
}

function wireDashboardEvents($root) {
    $root.find("#mnr-refresh-pricing").on("click", async function () {
        const $btn = jQuery(this);
        $btn.prop("disabled", true).text("Refreshing…");
        try {
            const { total, matched } = await refreshAllPricing();
            toastr?.success?.(`Matched pricing for ${matched}/${total} models.`);
        } catch (e) {
            console.error(MODULE_NAME, e);
            toastr?.error?.("Couldn't fetch OpenRouter pricing (check console).");
        } finally {
            openDashboard(true); // re-render in place
        }
    });

    $root.find(".mnr-tag-input").on("keydown", function (e) {
        if (e.key !== "Enter") return;
        const modelId = jQuery(this).data("model");
        const tag = jQuery(this).val()?.trim();
        if (!tag) return;
        const model = ensureModel(modelId);
        const normalized = tag.startsWith("#") ? tag : `#${tag}`;
        if (!model.tags.includes(normalized)) {
            model.tags.push(normalized);
            persist();
        }
        openDashboard(true);
    });

    $root.find(".mnr-tag-remove").on("click", function () {
        const modelId = jQuery(this).data("model");
        const tag = jQuery(this).data("tag");
        const model = ensureModel(modelId);
        model.tags = model.tags.filter(t => t !== tag);
        persist();
        openDashboard(true);
    });

    $root.find(".mnr-goto").on("click", function () {
        const mesId = Number(jQuery(this).data("mesid"));
        const chatId = jQuery(this).data("chatid");
        const charName = jQuery(this).data("char");
        goToMessage(mesId, chatId, charName);
    });
}

let dashboardOpen = false;

async function openDashboard(silentReopen = false) {
    const html = renderDashboardHtml();
    const $wrapper = jQuery(`<div class="mnr-dashboard-wrapper">${html}</div>`);
    wireDashboardEvents($wrapper);

    dashboardOpen = true;
    await callGenericPopup($wrapper, POPUP_TYPE.TEXT, "Model Notes & Ratings", {
        wide: true,
        large: true,
        okButton: "Close",
    });
    dashboardOpen = false;
}

function goToMessage(mesId, chatId, charName) {
    const context = getContext();
    const isCurrentChat = context.chatId === chatId || !chatId;

    if (isCurrentChat) {
        const $target = jQuery(`#chat .mes[mesid="${mesId}"]`);
        if ($target.length) {
            $target[0].scrollIntoView({ behavior: "smooth", block: "center" });
            $target.addClass("mnr-highlight");
            setTimeout(() => $target.removeClass("mnr-highlight"), 2000);
            return;
        }
    }

    // Different chat: SillyTavern has no stable URL-per-message scheme, and
    // reliably auto-opening an arbitrary character's chat file from an
    // extension varies by version, so we hand you the info instead of
    // guessing at an internal API that might silently fail.
    toastr?.info?.(
        `This message is in a different chat (character: ${charName || "unknown"}). Open that chat manually, then use this button again to jump to message #${mesId}.`,
        "Different chat",
        { timeOut: 8000 },
    );
}

// ---------- menu entry point ----------

function addMenuButton() {
    if (document.getElementById("mnr-menu-item")) return;
    const $item = jQuery(`
        <div id="mnr-menu-item" class="list-group-item flex-container flexGap5 interactable" tabindex="0">
            <i class="fa-solid fa-star"></i>
            <span>Model Notes & Ratings</span>
        </div>`);
    $item.on("click", () => openDashboard());

    const $menu = jQuery("#extensionsMenu");
    if ($menu.length) {
        $menu.append($item);
    } else {
        // Menu not built yet; retry shortly.
        setTimeout(addMenuButton, 1000);
    }
}

// ---------- init ----------

jQuery(async () => {
    ensureSettings();
    addMenuButton();

    eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (mesId) => addButtonToMessage(mesId));
    eventSource.on(event_types.USER_MESSAGE_RENDERED, (mesId) => addButtonToMessage(mesId));
    eventSource.on(event_types.MESSAGE_SWIPED, (mesId) => addButtonToMessage(mesId));
    eventSource.on(event_types.CHAT_CHANGED, () => setTimeout(scanAllMessages, 300));

    setTimeout(scanAllMessages, 1000);
});
