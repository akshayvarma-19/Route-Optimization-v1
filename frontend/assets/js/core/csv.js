/* ============================================================================
   csv.js — parsing and validation for the admin's bulk import.

   Validation is a frontend job: the admin sees what is wrong before anything
   is sent. Only rows that pass are submitted; the backend assigns drivers and
   optimises the batch.
   ========================================================================== */
window.CSV = (function () {
  "use strict";

  const COLUMNS = [
    { key: "customer_name",    aliases: ["customer_name", "customer", "name"],                 required: true },
    { key: "customer_phone",   aliases: ["customer_phone", "phone", "mobile", "contact"],      required: false },
    { key: "pickup_address",   aliases: ["pickup_address", "pickup"],                          required: false },
    { key: "delivery_address", aliases: ["delivery_address", "address", "delivery"],           required: true },
    { key: "lat",              aliases: ["lat", "latitude"],                                   required: true },
    { key: "lng",              aliases: ["lng", "lon", "long", "longitude"],                   required: true },
    { key: "weight_kg",        aliases: ["weight_kg", "weight", "package_weight", "kg"],       required: false },
    { key: "priority",         aliases: ["priority"],                                          required: false },
    { key: "time_window",      aliases: ["time_window", "window", "slot"],                     required: false },
    { key: "area",             aliases: ["area", "locality"],                                  required: false },
    { key: "pincode",          aliases: ["pincode", "pin", "zip", "postal_code"],              required: false }
  ];

  function splitLine(line) {
    const out = []; let cur = "", q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (ch === "," && !q) { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }

  function parse(text) {
    const lines = text.replace(/\r/g, "").split("\n").filter(l => l.trim().length);
    if (!lines.length) return { error: "The file is empty." };
    const header = splitLine(lines[0]).map(h => h.toLowerCase().replace(/\s+/g, "_"));
    const index = {};
    COLUMNS.forEach(c => { index[c.key] = header.findIndex(h => c.aliases.includes(h)); });

    const missing = COLUMNS.filter(c => c.required && index[c.key] < 0).map(c => c.key);
    if (missing.length) {
      return { error: "These required columns are missing: " + missing.join(", ") +
                      ". Found: " + header.join(", ") + "." };
    }
    const rows = lines.slice(1).map((line, i) => {
      const cells = splitLine(line);
      const data = {};
      COLUMNS.forEach(c => { data[c.key] = index[c.key] >= 0 ? (cells[index[c.key]] || "") : ""; });
      return { line: i + 2, data };
    });
    if (!rows.length) return { error: "The file has a header row but no orders." };
    return { header, rows };
  }

  function validateRow(data) {
    const e = {};
    if (!data.customer_name) e.customer_name = "Customer name is required";
    if (!data.delivery_address) e.delivery_address = "Delivery address is required";

    const lat = parseFloat(data.lat), lng = parseFloat(data.lng);
    if (!isFinite(lat)) e.lat = "Latitude must be a number";
    else if (lat < -90 || lat > 90) e.lat = "Latitude is out of range";
    if (!isFinite(lng)) e.lng = "Longitude must be a number";
    else if (lng < -180 || lng > 180) e.lng = "Longitude is out of range";

    if (data.weight_kg) {
      const w = parseFloat(data.weight_kg);
      if (!isFinite(w) || w <= 0) e.weight_kg = "Weight must be a number above zero";
    }
    if (data.priority && !["standard", "express"].includes(data.priority.toLowerCase())) {
      e.priority = "Priority must be standard or express";
    }
    if (data.time_window && !["am", "pm", "any"].includes(data.time_window.toLowerCase())) {
      e.time_window = "Window must be am, pm or any";
    }
    if (data.customer_phone && data.customer_phone.replace(/\D/g, "").length < 10) {
      e.customer_phone = "Phone number looks too short";
    }
    if (data.pincode && !/^\d{6}$/.test(String(data.pincode).trim())) {
      e.pincode = "Pincode should be six digits";
    }
    return e;
  }

  /* Rows ready to POST — only the ones that passed */
  function toPayload(row) {
    const d = row.data;
    return {
      customer_name: d.customer_name,
      customer_phone: d.customer_phone || null,
      pickup_address: d.pickup_address || null,
      delivery_address: d.delivery_address,
      area: d.area || d.delivery_address.split(",").slice(-2)[0] || "",
      pincode: d.pincode ? Number(d.pincode) : null,
      lat: parseFloat(d.lat), lng: parseFloat(d.lng),
      weight_kg: d.weight_kg ? parseFloat(d.weight_kg) : 1,
      priority: (d.priority || "standard").toLowerCase(),
      time_window: (d.time_window || "any").toLowerCase()
    };
  }

  function validate(rows) {
    return rows.map(r => {
      const errors = validateRow(r.data);
      return { line: r.line, data: r.data, errors, valid: Object.keys(errors).length === 0 };
    });
  }

  return { parse, validate, toPayload, COLUMNS };
})();
