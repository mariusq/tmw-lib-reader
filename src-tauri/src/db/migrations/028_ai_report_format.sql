-- Whether the AI report is about a manga or another book.
ALTER TABLE ai_reports ADD COLUMN format TEXT;
-- Earlier reports know only that a book consists of page images. Those that are not
-- manga are cookbooks, magazines and manuals, which the AI called nonfiction.
UPDATE ai_reports SET format=CASE
  WHEN COALESCE(json_extract(report_json,'$.pageImages'),0)>0 AND NOT EXISTS (
    SELECT 1 FROM ai_report_genres rg JOIN ai_genres g ON g.id=rg.genre_id
    WHERE rg.report_id=ai_reports.id AND g.name='Nonfiction') THEN 'manga'
  ELSE 'book' END;
