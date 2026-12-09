module.exports = (err, req, res, next) => {
  let status = err.status || 500, message = err.message, code = err.code;
  if (err.code === '23505') { status = 409; message = 'That already exists.'; code = 'conflict'; }
  else if (err.code === '22P02') { status = 404; message = 'Not found.'; code = 'not_found'; }
  else if (err.code === '23503') { status = 400; message = 'A referenced record does not exist.'; code = 'bad_reference'; }
  else if (err.type === 'entity.parse.failed') { status = 400; message = 'Invalid JSON.'; code = 'bad_json'; }
  if (status >= 500) { console.error(err); message = 'Something went wrong on our side.'; code = 'server_error'; }
  res.status(status).json({
    message,
    error: { message, code: typeof code === 'string' ? code : undefined }
  });
};
