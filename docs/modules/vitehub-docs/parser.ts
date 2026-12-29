import { blocks } from "comark-ui/blocks";
import { howItWorks } from "./how-it-works";

export default {
  plugins: [blocks({
    "product-hero"({ headings, paragraphs, props, hasSlot, slot, issue }) {
      if (headings[0]) slot("headline", headings[0]);
      else if (!props.headline && !hasSlot("headline")) issue("Add a Markdown heading for the headline.");
      if (paragraphs[0]) slot("tagline", paragraphs[0]);
      else if (!props.tagline && !hasSlot("tagline")) issue("Add a paragraph below the heading.");
    },
  }), howItWorks()],
};
