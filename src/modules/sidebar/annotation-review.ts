import { getString } from "../../utils/locale";
import type { ApprovedAnnotationChange } from "../../writes/annotation";
import { h } from "../ui/dom";
import { annotationCommentFragment } from "../ui/markdown";

export function renderAnnotationReview(
  doc: Document,
  change: ApprovedAnnotationChange,
) {
  const page = getString("context-image-page", {
    page: change.pageLabel || String(change.page),
  });
  const review = h(
    doc,
    "div",
    { class: "sap-annotation-review" },
    h(
      doc,
      "div",
      { class: "sap-annotation-type" },
      h(doc, "span", {
        class: "sap-annotation-swatch",
        role: "img",
        "aria-label": change.color,
        title: change.color,
      }),
      getString(`write-annotation-${change.type}`),
      " · ",
      h(
        doc,
        "a",
        {
          class: "sap-annotation-page",
          href: change.uri,
          title: change.uri,
          click: (event: Event) => {
            event.preventDefault();
            Zotero.getMainWindow()?.ZoteroPane.loadURI(change.uri);
          },
        },
        `${page} ↗`,
      ),
    ),
  );
  review.style.setProperty("--sap-annotation-color", change.color);
  if (change.text) {
    review.append(
      h(doc, "blockquote", { class: "sap-annotation-quote" }, change.text),
    );
  } else if (change.thumbnail) {
    review.append(
      h(doc, "img", {
        class: "sap-annotation-thumbnail",
        src: `data:${change.thumbnail.mimeType};base64,${change.thumbnail.data}`,
        alt: page,
      }),
    );
  }
  if (change.comment) {
    review.append(
      h(
        doc,
        "div",
        {
          class: "sap-annotation-comment sap-write-note",
          role: "group",
          "aria-label": getString("marginalia-comment"),
        },
        annotationCommentFragment(doc, change.comment),
      ),
    );
  }
  if (change.tags.length) {
    review.append(
      h(
        doc,
        "ul",
        {
          class: "sap-write-tags",
          "aria-label": getString("write-field-tags"),
        },
        ...change.tags.map((tag) => h(doc, "li", {}, tag)),
      ),
    );
  }
  if (change.unchanged) {
    review.append(
      h(
        doc,
        "div",
        { class: "sap-write-status" },
        getString("write-outcome-unchanged"),
      ),
    );
  }
  return review;
}
