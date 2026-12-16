-- Storage bucket user-files: only the file types the app works with, and at
-- most 25 MB each (unchanged). Spreadsheets (.xlsx, .xls, .csv) and PDFs.
-- The bucket stays private; the per-user folder policies are unchanged.
-- Apply AFTER 20261220000000_promise_dataset_unconfirmed.sql.
update storage.buckets
   set public = false,
       file_size_limit = 26214400,
       allowed_mime_types = array[
         'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
         'application/vnd.ms-excel',
         'text/csv',
         'application/pdf'
       ]
 where id = 'user-files';
