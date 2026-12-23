CREATE TABLE "vitehub_search" ("row" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, "idx" text NOT NULL, "id" text NOT NULL, "f0" text NOT NULL DEFAULT '', "f1" text NOT NULL DEFAULT '', "f2" text NOT NULL DEFAULT '', "f3" text NOT NULL DEFAULT '', "doc" tsvector NOT NULL);
--> statement-breakpoint
CREATE UNIQUE INDEX "vitehub_search_idx_id" ON "vitehub_search" ("idx", "id");
--> statement-breakpoint
CREATE INDEX "vitehub_search_doc" ON "vitehub_search" USING gin ("doc");
--> statement-breakpoint
-- The snippet of one row: ts_headline() on the first field that matches, with the accents of the stored text.
-- translate() folds the accents one character for one character, so a position in the folded text is the same
-- position in the stored text. The two lists come from postgresFoldTable() in src/text.ts.
CREATE FUNCTION "vitehub_search_snippet"(f0 text, f1 text, f2 text, f3 text, query tsquery) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE COST 500 AS $$
DECLARE
  accented text := 'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝàáâãäåçèéêëìíîïñòóôõöùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĨĩĪīĬĭĮįİĴĵĶķĹĺĻļĽľŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžƠơƯưǍǎǏǐǑǒǓǔǕǖǗǘǙǚǛǜǞǟǠǡǢǣǦǧǨǩǪǫǬǭǮǯǰǴǵǸǹǺǻǼǽǾǿȀȁȂȃȄȅȆȇȈȉȊȋȌȍȎȏȐȑȒȓȔȕȖȗȘșȚțȞȟȦȧȨȩȪȫȬȭȮȯȰȱȲȳḀḁḂḃḄḅḆḇḈḉḊḋḌḍḎḏḐḑḒḓḔḕḖḗḘḙḚḛḜḝḞḟḠḡḢḣḤḥḦḧḨḩḪḫḬḭḮḯḰḱḲḳḴḵḶḷḸḹḺḻḼḽḾḿṀṁṂṃṄṅṆṇṈṉṊṋṌṍṎṏṐṑṒṓṔṕṖṗṘṙṚṛṜṝṞṟṠṡṢṣṤṥṦṧṨṩṪṫṬṭṮṯṰṱṲṳṴṵṶṷṸṹṺṻṼṽṾṿẀẁẂẃẄẅẆẇẈẉẊẋẌẍẎẏẐẑẒẓẔẕẖẗẘẙẛẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặẸẹẺẻẼẽẾếỀềỂểỄễỆệỈỉỊịỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợỤụỦủỨứỪừỬửỮữỰựỲỳỴỵỶỷỸỹ';
  plain_letters text := 'AAAAAACEEEEIIIINOOOOOUUUUYaaaaaaceeeeiiiinooooouuuuyyAaAaAaCcCcCcCcDdEeEeEeEeEeGgGgGgGgHhIiIiIiIiIJjKkLlLlLlNnNnNnOoOoOoRrRrRrSsSsSsSsTtTtUuUuUuUuUuUuWwYyYZzZzZzOoUuAaIiOoUuUuUuUuUuAaAaÆæGgKkOoOoƷʒjGgNnAaÆæØøAaAaEeEeIiIiOoOoRrRrUuUuSsTtHhAaEeOoOoOoOoYyAaBbBbBbCcDdDdDdDdDdEeEeEeEeEeFfGgHhHhHhHhHhIiIiKkKkKkLlLlLlLlMmMmMmNnNnNnNnOoOoOoOoPpPpRrRrRrRrSsSsSsSsSsTtTtTtTtUuUuUuUuUuVvVvWwWwWwWwWwXxXxYyZzZzZzhtwyſAaAaAaAaAaAaAaAaAaAaAaAaEeEeEeEeEeEeEeEeIiIiOoOoOoOoOoOoOoOoOoOoOoOoUuUuUuUuUuUuUuYyYyYyYy';
  body text := '';
  candidate text;
  folded text;
  marked text;
  start integer;
  restored text := '';
  offset_in_body integer := 0;
  character text;
BEGIN
  FOREACH candidate IN ARRAY ARRAY[f0, f1, f2, f3] LOOP
    IF candidate <> '' AND (body = '' OR to_tsvector('simple', translate(candidate, accented, plain_letters)) @@ query) THEN
      body := candidate;
      EXIT WHEN to_tsvector('simple', translate(candidate, accented, plain_letters)) @@ query;
    END IF;
  END LOOP;
  folded := translate(body, accented, plain_letters);
  marked := ts_headline('simple', folded, query, 'StartSel=' || chr(57344) || ', StopSel=' || chr(57345) || ', MinWords=12, MaxWords=24, ShortWord=0');
  start := strpos(folded, replace(replace(marked, chr(57344), ''), chr(57345), ''));
  IF start = 0 THEN
    RETURN marked;
  END IF;
  FOR i IN 1..length(marked) LOOP
    character := substr(marked, i, 1);
    IF character = chr(57344) OR character = chr(57345) THEN
      restored := restored || character;
    ELSE
      restored := restored || substr(body, start + offset_in_body, 1);
      offset_in_body := offset_in_body + 1;
    END IF;
  END LOOP;
  RETURN restored;
END
$$;
