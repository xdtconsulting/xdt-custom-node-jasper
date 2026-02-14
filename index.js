var { importClass, ensureJvm, appendClasspath, newProxy, config } = require('java-bridge'),
	fs = require('fs'),
	path = require('path'),
	extend = require('extend'),
	util = require('util'),
	temp = require('temp'),
	async = require('async');

var defaults = { reports: {}, drivers: {}, conns: {}, tmpPath: '/tmp' };

function walk(dir, done) {
	var results = [];
	fs.readdir(dir, function (err, list) {
		if (err) return done(err);
		var pending = list.length;
		if (!pending) return done(null, results);
		list.forEach(function (file) {
			file = path.join(dir, file);
			fs.stat(file, function (err, stat) {
				if (stat && stat.isDirectory()) {
					walk(file, function (err, res) {
						results = results.concat(res);
						if (!--pending) done(null, results);
					});
				} else {
					results.push(file);
					if (!--pending) done(null, results);
				}
			});
		});
	});
};

/*
 * options: {
 * 	path: , //Path to jasperreports-x.x.x-project directory
 *  tmpPath: '/tmp', // Path to a folder for storing compiled report files
 * 	reports: {
 * 		// Report Definition
 * 		"name": {
 * 			jasper: , //Path to jasper file,
 * 			jrxml: , //Path to jrxml file,
 * 			conn: , //Connection name, definition object or false (if false defaultConn won't apply)
 * 		}
 * 	},
 * 	drivers: {
 *		// Driver Definition
 * 		"name": {
			path: , //Path to jdbc driver jar
			class: , //Class name of the driver (what you would tipically place in "Class.forName()" in java)
			type: //Type of database (mysql, postgres)
		}
 * 	},
 * 	conns: {
 *		// Connection Definition
 * 		"name": {
 * 			host: , //Database hostname or IP
 * 			port: , //Database Port
 * 			dbname: , //Database Name
 * 			user: , //User Name
 * 			pass: , //User Password
 * 			jdbc: , //jdbc connection string
 *			driver: //name or definition of the driver for this conn
 * 		}
 *	},
 *	defaultConn: , //Default Connection name
	java: //Array of java options, for example ["-Djava.awt.headless=true"]
 * }
 */
function jasper(options) {
	var self = this;
	self.parentPath = path.dirname(module.parent.filename);
	var jrPath = path.resolve(self.parentPath, options.path || '.');

	// Initialize JVM with java-bridge
	var jvmOpts = [];
	if (options.java) {
		if (util.isArray(options.java)) {
			jvmOpts = options.java;
		} else if (typeof options.java == 'string') {
			jvmOpts = [options.java];
		}
	}

	// Ensure JVM is started
	ensureJvm({
		opts: jvmOpts
	});

	async.auto({
		jrJars: function (cb) {
			try {
				// Check if lib and dist directories exist
				var hasLibDir = fs.existsSync(path.join(jrPath, 'lib')) && fs.statSync(path.join(jrPath, 'lib')).isDirectory();
				var hasDistDir = fs.existsSync(path.join(jrPath, 'dist')) && fs.statSync(path.join(jrPath, 'dist')).isDirectory();

				if (hasLibDir && hasDistDir) {
					async.parallel([
						function (cb) {
							walk(path.join(jrPath, 'dist'), function (err, results) {
								cb(err, results);
							});
						},
						function (cb) {
							walk(path.join(jrPath, 'lib'), function (err, results) {
								cb(err, results);
							});
						}
					], function (err, results) {
						if (err) return cb(err);
						var r = results.shift();
						results.forEach(function (item) {
							r = r.concat(item);
						});
						cb(null, r);
					})
				} else if (fs.existsSync(jrPath)) {
					walk(jrPath, function (err, results) {
						cb(err, results || []);
					});
				} else {
					console.warn('Warning: JasperReports path not found: ' + jrPath);
					console.warn('Please ensure the path option points to your JasperReports directory.');
					cb(null, []); // Return empty array instead of failing
				}
			} catch (err) {
				console.error('Error accessing JasperReports path: ' + jrPath);
				console.error(err.message);
				cb(null, []); // Return empty array instead of failing
			}
		},
		dirverJars: function (cb) {
			var results = [];
			if (options.drivers) {
				for (var i in options.drivers) {
					results.push(path.resolve(self.parentPath, options.drivers[i].path));
				}
			}
			cb(null, results);
		},
		loadJars: ['jrJars', 'dirverJars', function (results, cb) {
			var jarFiles = [];
			
			// Safely handle undefined results
			var jrJars = results.jrJars || [];
			var dirverJars = results.dirverJars || [];
			
			jrJars.concat(dirverJars).forEach(function (file) {
				if (path.extname(file) == '.jar') {
					jarFiles.push(file);
				}
			});
			
			// Load all JARs at once with java-bridge
			if (jarFiles.length > 0) {
				appendClasspath(jarFiles);
				console.log('Loaded', jarFiles.length, 'JAR files');
			} else {
				console.warn('Warning: No JAR files found to load');
			}
			cb();
		}],
		debug: ['loadJars', function (results, cb) {
			// Debug configuration - java-bridge doesn't need this setup
			cb();
		}],
		loadClass: ['loadJars', function (results, cb) {
			// Load driver classes
			async.eachSeries(Object.keys(options.drivers || {}), function(driverName, done) {
				var driver = options.drivers[driverName];
				importClass(driver.class).then(function(DriverClass) {
					return DriverClass.newInstanceSync();
				}).then(function() {
					done();
				}).catch(done);
			}, cb);
		}],
		imports: ['loadClass', function (results, cb) {
			// Import all required Java classes
			Promise.all([
				importClass('java.sql.DriverManager'),
				importClass('net.sf.jasperreports.engine.JREmptyDataSource'),
				importClass('net.sf.jasperreports.engine.data.JsonDataSource'),
				importClass('java.io.ByteArrayInputStream'),
				importClass('net.sf.jasperreports.engine.JasperCompileManager'),
				importClass('java.util.HashMap'),
				importClass('net.sf.jasperreports.engine.JasperFillManager'),
				importClass('net.sf.jasperreports.engine.JasperExportManager'),
				importClass('java.util.Locale'),
				importClass('net.sf.jasperreports.engine.export.ooxml.JRXlsxExporter'),
				importClass('net.sf.jasperreports.engine.export.ooxml.JRDocxExporter'),
				importClass('net.sf.jasperreports.engine.export.JRCsvExporter'),
				importClass('net.sf.jasperreports.engine.JRExporterParameter'),
				importClass('net.sf.jasperreports.engine.export.JRXlsExporter')
			]).then(function(classes) {
				self.dm = classes[0];
				self.jreds = classes[1];
				self.jrjsonef = classes[2];
				self.jbais = classes[3];
				self.jcm = classes[4];
				self.hm = classes[5];
				self.jfm = classes[6];
				self.jem = classes[7];
				self.loc = classes[8];
				self.JRXlsxExporter = classes[9];
				self.JRDocxExporter = classes[10];
				self.JRCsvExporter = classes[11];
				self.JRExporterParameter = classes[12];
				self.JRXlsExporter = classes[13];
				cb();
			}).catch(cb);
		}]

	}, function (err) {
		if (err) {
			console.error('Error initializing jasper:', err);
			if (self.ready) {
				self.ready(err);
			}
			return;
		}
		if (self.ready) {
			self.ready();
		}
	});

	delete options.path;
	extend(self, defaults, options);
}

jasper.prototype.ready = function (f) {
	var self = this;
	self.ready = f;
};

/*
 * name = Report Name
 * def = Report Definition
 */
jasper.prototype.add = function (name, def) {
	this.reports[name] = def;
}

jasper.prototype.pdf = function (report) {
	return this.export(report, 'pdf');
}

jasper.prototype.xlsx = function (report) {
	return this.export(report, 'xlsx');
}

jasper.prototype.docx = function (report) {
	return this.export(report, 'docx');
}
jasper.prototype.csv = function (report) {
	return this.export(report, 'csv');
}
/*
 * report can be of any of the following types:
 * _ A string that represents report's name. No data is supplied.. defaultConn will be applied to get data with reports internal query.
 * _ An object that represents report's definition. No data is supplied.. defaultConn will be applied to get data with reports internal query.
 * _ An object that represents reports, data and properties to override for this specific method call.
 *
 * 	{
 * 		report: , //name, definition or an array with any combination of both
 * 		data: {}, //Data to be applied to the report. If there is an array of reports, data will be applied to each.
 * 		override: {} //properties of report to override for this specific method call.
 * 	}
 * _ An array with any combination of the three posibilities described before.
 * _ A function returning any combination of the four posibilities described before.
 */

var validConnections = {};
jasper.prototype.export = function (report, type) {

	var self = this;

	if (!type) return;

	type = type.charAt(0).toUpperCase() + type.toLowerCase().slice(1);

	var processReport = function (report) {
		if (typeof report == 'string') {
			return [extend({}, self.reports[report])];
		} else if (util.isArray(report)) {
			var ret = [];
			report.forEach(function (i) {
				ret = ret.concat(processReport(i));
			});
			return ret;
		} else if (typeof report == 'function') {
			return processReport(report());
		} else if (typeof report == 'object') {
			if (report.data || report.override) {
				var reps = processReport(report.report);
				return reps.map(function (i) {
					if (report.override) {
						extend(i, report.override);
					}
					i.data = report.data;
					i.dataset = report.dataset;
					i.query = report.query;
					return i;
				})
			} else {
				return [report];
			}
		}
	};

	var processConn = function (conn, item) {
		if (conn == 'in_memory_json') {
			var jsonString = JSON.stringify(item.dataset);

			// Convert string to byte array for Java
			var byteArray = Buffer.from(jsonString);
			
			// Create ByteArrayInputStream and JsonDataSource
			var bais = new self.jbais(byteArray);
			return new self.jrjsonef(bais, item.query || '');
		} else if (typeof conn == 'string') {
			conn = self.conns[conn];
		} else if (typeof conn == 'function') {
			conn = conn();
		} else if (conn !== false && self.defaultConn) {
			conn = self.conns[self.defaultConn];
		}

		if (conn) {
			if (typeof conn.driver == 'string') {
				conn.driver = self.drivers[conn.driver];
			}
			var connStr = conn.jdbc ? conn.jdbc : 'jdbc:' + conn.driver.type + '://' + conn.host + ':' + conn.port + '/' + conn.dbname;

			if (!validConnections[connStr] || !validConnections[connStr].isValidSync(conn.validationTimeout || 1)) {
				validConnections[connStr] = self.dm.getConnectionSync(connStr, conn.user, conn.pass);
			}
			return validConnections[connStr];
		} else {

			return new self.jreds();

		}

	};

	var parseLocale = function (localeString) {
		var tokens = localeString.split(/[_|-]/);

		if (tokens.length > 1) {
			return new self.loc(tokens[0], tokens[1]);
		}
		else {
			return new self.loc(tokens[0]);
		}
	}

	var reports = processReport(report);
	var prints = [];
	reports.forEach(function (item) {
		if (!item.jasper && item.jrxml) {
			item.jasper = self.compileSync(item.jrxml, self.tmpPath);
		}

		if (item.jasper) {
			var data = null;
			if (item.data) {
				data = new self.hm();
				for (var j in item.data) {
					if (j === 'REPORT_LOCALE') {
						item.data[j] = parseLocale(item.data[j]);
					}
					data.putSync(j, item.data[j])
				}
			}
			var conn = processConn(item.conn, item);

			var p
			if (type === 'Xlsx' || type === 'Docx' || type === 'Csv') {
				p = self.jfm.fillReportToFileSync(path.resolve(self.parentPath, item.jasper), data, conn);
			} else if (type === 'Pdf') {
				p = self.jfm.fillReportSync(path.resolve(self.parentPath, item.jasper), data, conn);
			}
			prints.push(p);
		}
	});
	if (prints.length) {
		var master = prints.shift();
		prints.forEach(function (p) {
			var s = p.getPagesSync().sizeSync();
			for (var j = 0; j < s; j++) {
				master.addPageSync(p.getPagesSync().getSync(j));
			}
		});
		var tempName;
		if (type === 'Xlsx') {
			tempName = temp.path({ suffix: '.xlsx' });
			var jrxlsxExporter = new self.JRXlsxExporter();
			jrxlsxExporter.setParameterSync(self.JRExporterParameter.INPUT_FILE_NAME, master);
			jrxlsxExporter.setParameterSync(self.JRExporterParameter.OUTPUT_FILE_NAME, tempName);
			jrxlsxExporter.setParameterSync(self.JRExporterParameter.IS_ONE_PAGE_PER_SHEET, false);
			jrxlsxExporter.setParameterSync(self.JRExporterParameter.IS_REMOVE_EMPTY_SPACE_BETWEEN_ROWS, true);
			jrxlsxExporter.setParameterSync(self.JRExporterParameter.IS_WHITE_PAGE_BACKGROUND, false);
			jrxlsxExporter.exportReportSync();
			fs.unlinkSync(master);
		} else if (type === 'Docx') {
			tempName = temp.path({ suffix: '.docx' });
			var jrdocxExporter = new self.JRDocxExporter();
			jrdocxExporter.setParameterSync(self.JRExporterParameter.INPUT_FILE_NAME, master);
			jrdocxExporter.setParameterSync(self.JRExporterParameter.OUTPUT_FILE_NAME, tempName);
			jrdocxExporter.setParameterSync(self.JRExporterParameter.FLEXIBLE_ROW_HEIGHT, true);
			jrdocxExporter.setParameterSync(self.JRExporterParameter.FRAMES_AS_NESTED_TABLES, false);
			jrdocxExporter.setParameterSync(self.JRExporterParameter.WRAP_TEXT, true);
			jrdocxExporter.setParameterSync(self.JRExporterParameter.IS_PAGINATED, false);
			jrdocxExporter.exportReportSync();
			fs.unlinkSync(master);
		} else if (type === 'Csv') {
			tempName = temp.path({ suffix: '.csv' });
			var jrcsvExporter = new self.JRCsvExporter();
			jrcsvExporter.setParameterSync(self.JRExporterParameter.INPUT_FILE_NAME, master);
			jrcsvExporter.setParameterSync(self.JRExporterParameter.OUTPUT_FILE_NAME, tempName);
			jrcsvExporter.exportReportSync();
			fs.unlinkSync(master);
		} else if (type === 'Pdf') {
			tempName = temp.path({ suffix: '.pdf' });
			self.jem['exportReportTo' + type + 'FileSync'](master, tempName);
			var exp = fs.readFileSync(tempName);
			fs.unlinkSync(tempName);
			return exp;
		}
		var exp = fs.readFileSync(tempName);
		fs.unlinkSync(tempName);
		return exp;
	}
	return '';
}

/*
 * compiles all reports added to the reports definition collection with a jrxml file specified
 *
 * dstFolder = destination folder path where the compiled report files will be placed. If not specified, will use the options tmpPath or the defaults tmpPath value.
 *
 */
jasper.prototype.compileAllSync = function (dstFolder) {
	var self = this;
	for (var name in self.reports) {
		var report = self.reports[name];
		if (report.jrxml) {
			report.jasper = self.compileSync(report.jrxml, dstFolder || self.tmpPath);
		}
	}
}

/*
 * compiles a jrxml report file to a jasper file with the same name
 *
 * dstFolder = destination folder path where the compiled report files will be placed. If not specified, will use the options tmpPath or the defaults tmpPath value.
 *
 * returns the full path of the created jasper file
 *
 */
jasper.prototype.compileSync = function (jrxmlFile, dstFolder) {
	var self = this;
	var name = path.basename(jrxmlFile, '.jrxml');
	var file = path.join(dstFolder || self.tmpPath, name + '.jasper');
	
	// Use static method call with java-bridge
	self.jcm.compileReportToFileSync(
		path.resolve(self.parentPath, jrxmlFile), 
		file
	);
	return file;
};

jasper.prototype.toJsonDataSource = function (dataset, query) {
	var self = this;
	var jsonString = JSON.stringify(dataset);
	var byteArray = Buffer.from(jsonString);
	return new self.jrjsonef(new self.jbais(byteArray), query || '');
}

module.exports = function (options) {
	return new jasper(options)
};
