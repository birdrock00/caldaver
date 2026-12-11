/*
 * Copyright (C) Jorge López Pérez <jorge@adobo.org>
 *
 *  This file is part of Caldaver.
 *
 *  Caldaver is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  any later version.
 *
 *  Caldaver is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with Caldaver.  If not, see <http://www.gnu.org/licenses/>.
 */

// Useful names
var dustbase = {};
var event_details_popup;
var mobile_viewport_query = '(max-width: 900px)';
var mobile_calendar_previous_event_days = 0;

var is_mobile_viewport = function is_mobile_viewport() {
  if (window.matchMedia !== undefined) {
    return window.matchMedia(mobile_viewport_query).matches;
  }

  return $(window).width() <= 900;
};

var calendar_header_for_viewport = function calendar_header_for_viewport() {
  if (is_mobile_viewport()) {
    return {
      right: '',
      center: '',
      left: ''
    };
  }

  return {
    right: 'month,agendaWeek,agendaDay customizable_list',
    center: 'title',
    left: 'today prev,next'
  };
};

var calendar_default_view_for_viewport = function calendar_default_view_for_viewport(fullcalendar_views) {
  if (is_mobile_viewport()) {
    return 'customizable_list';
  }

  // [E42] Restore the last user-selected view on desktop. Falls back to
  // the user preference if no saved value exists.
  try {
    var saved = window.localStorage && window.localStorage.getItem('caldaver.last_calendar_view');
    if (saved && fullcalendar_views[saved] !== undefined) {
      return fullcalendar_views[saved];
    }
  } catch (e) { /* ignore */ }

  return fullcalendar_views[CaldaverUserPrefs.default_view];
};

var calendar_list_duration_days = function calendar_list_duration_days() {
  var preferred_days = parseInt(CaldaverUserPrefs.list_days);

  if (is_mobile_viewport()) {
    return Math.max(120, preferred_days || 0);
  }

  return preferred_days || 7;
};

var mobile_previous_events_step_days = function mobile_previous_events_step_days() {
  return Math.min(14, Math.max(7, Math.floor(calendar_list_duration_days() / 8)));
};

var calendar_list_visible_range = function calendar_list_visible_range(current_date) {
  var start = moment.isMoment(current_date) ? current_date.clone() : moment(current_date);
  var duration_days = calendar_list_duration_days();

  start.startOf('day');

  if (is_mobile_viewport()) {
    start.subtract(mobile_calendar_previous_event_days, 'days');
  }

  return {
    start: start,
    end: start.clone().add(duration_days + mobile_calendar_previous_event_days, 'days')
  };
};

var default_calendar_timezone = 'America/Los_Angeles';

var calendar_timezone = function calendar_timezone() {
  return CaldaverUserPrefs.timezone || default_calendar_timezone;
};

var available_calendar_timezones = function available_calendar_timezones() {
  if (CaldaverConf.available_timezones !== undefined && CaldaverConf.available_timezones.length > 0) {
    return CaldaverConf.available_timezones;
  }

  if (moment.tz !== undefined && moment.tz.names !== undefined) {
    return moment.tz.names();
  }

  return [ default_calendar_timezone, 'UTC' ];
};

var timezone_select_options = function timezone_select_options(selected_timezone) {
  var selected = selected_timezone || calendar_timezone();
  var seen = {};
  var options = [];

  $.each([ selected ].concat(available_calendar_timezones()), function(index, timezone) {
    if (timezone === undefined || timezone === '' || seen[timezone] === true) {
      return true;
    }

    seen[timezone] = true;
    options.push({
      name: timezone,
      label: timezone
    });
  });

  return options;
};

var form_timezone = function form_timezone(where) {
  var selected = $(where).find('select[name="timezone"]').val();

  return selected || calendar_timezone();
};

$(document).ready(function() {
  // translations is loaded in HTML body (TODO make it more elegant)
  setTranslations(translations);

  // Dust.js i18n helper
  dust.helpers.i18n = function i18n(chunk, context, bodies, params) {
    var i18n_params = {};
    var i18n_name = params.name;
    var i18n_type = params.type;

    delete params.name;
    delete params.type;

    for (var key in params) {
      if (params.hasOwnProperty(key)) {
        var param_name = '%' + key;
        i18n_params[param_name] = dust.helpers.tap(params[key],
          chunk, context);
      }
    }
    return chunk.write(t(i18n_type, i18n_name, i18n_params));
  };

  set_default_datepicker_options();

  // Dust.js base context
  dustbase = dust.makeBase({
    default_calendar_color: CaldaverConf.default_calendar_color,
    base_url: CaldaverConf.base_url,
    base_app_url: CaldaverConf.base_app_url,
    csrf_token_name: csrf_id,
    csrf_token_value: csrf_value,
    enable_calendar_sharing: CaldaverConf.enable_calendar_sharing,
    // Sorry for this!
    numbers1to31: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31],
  });

  // Default colorpicker options
  set_default_colorpicker_options();

  // Keep session active
  keep_session_active();

  // Handle expired sessions
  handle_expired_session();

  // Preference name to Fullcalendar view name translation
  var fullcalendar_views = {
    'month': 'month',
    'week': 'agendaWeek',
    'day': 'agendaDay',
    'list': 'customizable_list'
  };

  // Enable full calendar
  $('#calendar_view').fullCalendar({
    selectable: true,
    editable: true,
    timezone: calendar_timezone(),
    firstDay: CaldaverUserPrefs.weekstart,
    timeFormat: CaldaverDateAndTime.fullCalendarFormat[CaldaverUserPrefs.time_format],
    fixedWeekCount: false,
    weekNumbers: CaldaverUserPrefs.show_week_nb,
    weekNumberCalculation: 'ISO',
    weekNumbersWithinDays: true,
    height: calendar_height(),
    windowResize: function(view) {
      var new_height = calendar_height();
      $(this).fullCalendar('option', 'height', new_height);
      $(this).fullCalendar('option', 'header', calendar_header_for_viewport());
      // Mobile now exposes Etar's Day / Week / Month / Agenda choices. Keep the
      // selected view across rotation instead of forcing Agenda on every resize.
      sync_mobile_calendar_chrome(view);
      add_refresh_button();
    },
    views: {
      customizable_list: {
        type: 'list',
        visibleRange: calendar_list_visible_range,
        dateIncrement: { days: calendar_list_duration_days() },
        listDayFormat: 'dddd',
        listDayAltFormat: 'MMMM D'
      }
    },
    header: calendar_header_for_viewport(),
    navLinks: true,

    columnHeaderHtml: function(date) {
      var dayName = date.format('ddd');
      try {
        var viewName = $('#calendar_view').fullCalendar('getView').name;
        if (viewName === 'month') {
          return dayName;
        }
        var now = moment.tz(calendar_timezone());
        if (viewName === 'agendaWeek' && date.format('YYYY-MM-DD') === now.format('YYYY-MM-DD')) {
          return dayName + ' <span class="fc-header-today-circle">' + date.format('D') + '</span>';
        }
      } catch(e) {}
      return dayName + ' ' + date.format('M/D');
    },

    defaultView: calendar_default_view_for_viewport(fullcalendar_views),
    theme: true, // use jQuery UI themeing
    slotLabelFormat: CaldaverDateAndTime.fullCalendarFormat[CaldaverUserPrefs.time_format],
    slotMinutes: 30,
    firstHour: 8,
    nowIndicator: CaldaverUserPrefs.show_now_indicator,

    // Default event durations. Used when dropping events
    defaultTimedEventDuration: '01:00:00',
    defaultAllDayEventDuration: { days: 1 },

    // Limit cell heignt
    eventLimit: true,

    allDayDefault: false,

    loading: function(bool) {
      loading(bool);
    },

    eventRender: event_render_callback,
    eventClick: event_click_callback,
    viewRender: function(view, element) {
      sync_mobile_calendar_chrome(view);
      insert_mobile_previous_events_row(view);

      var cal = $('#calendar_view');
      var todayBtn = cal.find('.fc-today-button');
      var now = moment.tz(calendar_timezone());
      var viewContainsToday = view.start <= now && now <= view.end;
      if (!viewContainsToday && todayBtn.length) {
        todayBtn.removeClass('ui-state-disabled fc-state-disabled')
                .prop('disabled', false);
      }

      // [E42] Persist the user's selected view name so it survives page
      // reloads. Skip the customizable_list view on mobile (that's the
      // default there anyway).
      if (view && view.name && view.name !== 'customizable_list') {
        try {
          if (window.localStorage) {
            window.localStorage.setItem('caldaver.last_calendar_view', view.name);
          }
        } catch (e) { /* ignore */ }
      }
    },
    eventAfterAllRender: function(view) {
      insert_mobile_previous_events_row(view);
    },

    // Add new event by dragging. Click also triggers this event,
    // if you define dayClick and select there is some kind of
    // collision between them.
    select: slots_drag_callback,


    // Use default select helper. Useful for creating events in agenda view
    selectHelper: false,

    eventResize: event_resize_callback,
    eventDrop: event_drop_callback
  });

  // [E45] Number-key shortcuts for the four primary calendar views. Only
  // fires on the calendar page when no dialog or input is focused so we
  // don't hijack typing. 1=month, 2=week, 3=day, 4=list.
  $(document).on('keydown.calendarShortcuts', function(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) {
      return;
    }
    if (e.key !== '1' && e.key !== '2' && e.key !== '3' && e.key !== '4') {
      return;
    }
    // Skip when a dialog overlay is open or focus is in a form field.
    if ($('.ui-widget-overlay:visible').length > 0) {
      return;
    }
    var $active = $(document.activeElement);
    if ($active.is('input, textarea, select, [contenteditable="true"]')) {
      return;
    }
    var view_map = { '1': 'month', '2': 'agendaWeek', '3': 'agendaDay', '4': 'customizable_list' };
    var target = view_map[e.key];
    if (!target) {
      return;
    }
    if (is_mobile_viewport() && target !== 'customizable_list') {
      // List view is the only one that makes sense on phones; ignore the
      // other shortcuts there.
      return;
    }
    try {
      $('#calendar_view').fullCalendar('changeView', target);
    } catch (err) { /* ignore */ }
  });

  // Event details popup
  event_details_popup = $('#event_details').qtip({
    id: 'event_details',
    prerender: false,
    content: {
      text: '.',
      title: {
        button: true
      }
    },
    position: {
      my: 'bottom center',
      at: 'top center',
      target: 'mouse',
      viewport: $('#calendar_view'),
      adjust: {
        mouse: false,
        scroll: false
      }
    },
    style: {
      classes: 'view_event_details qtip-bootstrap qtip-shadow',
      tip: true
    },
    show: {
      target: $('#calendar_view'),
      event: false,
      solo: $('#calendar_view'),
      effect: false
    },
    hide: {
      fixed: true,
      event: 'unfocus',
      effect: false
    },

    events: {
      show: function (event, api) {
        if (api.elements && api.elements.tooltip) {
          api.elements.tooltip.attr('role', 'dialog').attr('aria-modal', 'false');
        }

        $(this)
          .find('.remove')
          .off('click')
          .on('click', function(e) {
            var event_id = $(this).data('event-id');

            event_delete(event_id);

            event_details_popup.hide();
            e.preventDefault();
          })
        .end()
          .find('.modify')
          .off('click')
          .on('click', function(e) {
            var event_id = $(this).data('event-id');

            modify_event_handler(event_id);

            event_details_popup.hide();
            e.preventDefault();
          });

        $(window).on('keydown.tooltipevents', function(e) {
          if(e.keyCode === $.ui.keyCode.ESCAPE) {
            api.hide(e);
          }
        });
      },

      hide: function (event, api) {
        $(window).off('keydown.tooltipevents');
      }
    }

  }).qtip('api');


  // Refresh link
  add_refresh_button();

  // Date picker above calendar
  render_template('datepicker_button', {}, function(out) {
    $('#calendar_view .fc-center').append(out);
    $('#datepicker_fullcalendar') .datepicker({
      changeYear: true,
      closeText: t('labels', 'cancel'),
      // [H-02/F-23] The proxy input is visually hidden but still focusable;
      // focus-open would pop the IME on phones. Programmatic show() (the
      // Choose-date button) still drives the calendar.
      showOn: 'none',
      onSelect: function(date, text) {
        goto_datepicker_selection($(this));
      }
    })
    .prev()
      .on('click', function() {
        show_calendar_datepicker();
      });
  });

  $('#calendar_view').fullCalendar('renderEvent',
    {
      title: 'Little portal',
      start: '1985-02-15T00:00:00Z',
      end: '1985-02-15T23:59:59Z',
      allDay: true,
      editable: false,
      color: '#E78AEF'
    },
    true);

  $('.fc-prev-button').attr('aria-label', 'Previous');
  $('.fc-next-button').attr('aria-label', 'Next');
  $('.fc-today-button').attr('aria-label', 'Today');
  $('.fc-month-button').attr('aria-label', 'Month view');
  $('.fc-agendaWeek-button').attr('aria-label', 'Week view');
  $('.fc-agendaDay-button').attr('aria-label', 'Day view');


  /*************************************************************
   * Keyboard shortcuts
   *************************************************************/

  $(document).on('keydown', function(e) {
    if ($(e.target).is('input, textarea, select')) {
      return;
    }

    if ($('.ui-dialog:visible').length > 0) {
      return;
    }

    var view = $('#calendar_view').fullCalendar('getView');
    if (!view) {
      return;
    }

    switch(e.which) {
      case 37:
        $('#calendar_view .fc-prev-button').click();
        e.preventDefault();
        break;
      case 39:
        $('#calendar_view .fc-next-button').click();
        e.preventDefault();
        break;
      case 84:
        $('#calendar_view .fc-today-button').click();
        e.preventDefault();
        break;
    }
  });


  /*************************************************************
   * Calendar list events
   *************************************************************/

  // Editing a calendar
  $('div.calendar_list').on('click', '.cfg', function(e) {
    e.stopPropagation();
    var calentry = $(this).closest('li.available_calendar');
    calendar_modify_dialog($(calentry[0]).data());
  })
  .on('click', '.delete_shared_calendar', function(e) {
    e.stopPropagation();
    var calentry = $(this).closest('li.available_calendar');
    shared_calendar_remove_dialog($(calentry[0]).data());
  })
  .on('click', 'li.available_calendar', function(e) {
    if ($(e.target).closest('.cfg').length > 0) {
      return;
    }

    // Make calendar hidden
    toggle_calendar($(this));
  })
  .on('keydown', '.calendar-toggle', function(e) {
    if (e.keyCode !== $.ui.keyCode.ENTER && e.keyCode !== $.ui.keyCode.SPACE) {
      return;
    }

    e.preventDefault();
    toggle_calendar($(this).closest('li.available_calendar'));
  });

  // First time load: create calendar list
  update_calendar_list(true);

  $('#sidebar').on('click', '#toggle_all_shared_calendars', function(e) {
    e.preventDefault();
    var shared_cals = $('#shared_calendar_list').find('ul').children();
    if ($(this).hasClass('hide_all')) {
      $.map(shared_cals, function(e, i) {
        hide_calendar($(e));
      });
      $(this)
        .removeClass('hide_all')
        .addClass('show_all')
        .attr('aria-pressed', 'false')
        .find('i')
          .removeClass('fa-eye-slash')
          .addClass('fa-eye');
    } else {
      $.map(shared_cals, function(e, i) {
        show_calendar($(e));
      });
      $(this)
        .removeClass('show_all')
        .addClass('hide_all')
        .attr('aria-pressed', 'true')
        .find('i')
          .removeClass('fa-eye')
          .addClass('fa-eye-slash');
    }
  });

  // Create calendar
  $('#shared_calendar_add')
    .on('click', calendar_create_dialog);

  /*************************************************************
   * End of calendar list events
   *************************************************************/

  /*************************************************************
   * Shortcuts
   *************************************************************/

  $('#shortcut_add_event')
    .on('click', function() {
      var start = $('#calendar_view').fullCalendar('getDate');
      var data = {
          start: start,
          end: moment(start).add(1, 'hours'),
          allDay: false,
          view: 'month'
      };

      // Unselect every single day/slot
      $('#calendar_view').fullCalendar('unselect');
      open_event_edit_dialog(data);
    });

    // Printing
    setup_print_tweaks();
    setup_topbar_menu();
    setup_mobile_calendar_chrome();
    setup_android_back_behavior();

});


/**
 * Used to calculate calendar view height
 */
var calendar_height = function calendar_height() {
  var offset = $('#calendar_view').offset();
  var calculated_height = $(window).height() - Math.ceil(offset.top) - 30;

  if (is_mobile_viewport()) {
    return Math.max(720, calculated_height);
  }

  return Math.max(480, calculated_height);
};

var setup_mobile_calendar_chrome = function setup_mobile_calendar_chrome() {
  $('#mobile_calendar_date_action').on('click', function(e) {
    e.preventDefault();
    show_calendar_datepicker();
  });

  $('#mobile_calendar_more_action').on('click', function(e) {
    e.preventDefault();
    var $popup = $('#etar_calendar_view_popup');
    if ($popup.length > 0 && is_mobile_viewport()) {
      var open = $popup.prop('hidden');
      $popup.prop('hidden', !open);
      $(this).attr('aria-expanded', open ? 'true' : 'false');
    }
  });

  sync_mobile_calendar_chrome();
};

var sync_mobile_calendar_chrome = function sync_mobile_calendar_chrome(view) {
  var $calendar = $('#calendar_view');

  if ($calendar.data('fullCalendar') === undefined) {
    return;
  }

  var date = $calendar.fullCalendar('getDate');

  if (!date || !moment.isMoment(date)) {
    return;
  }

  var view_name = view && view.name;
  if (!view_name) {
    try { view_name = $calendar.fullCalendar('getView').name; } catch (e) { view_name = ''; }
  }

  // CalendarToolbarHandler in Etar shows Month + Year in Month/Week and a
  // full date + weekday subtitle in Day/Agenda. This markup is mobile-only;
  // desktop Calendar and the other application sections never render it.
  if (is_mobile_viewport() && (view_name === 'month' || view_name === 'agendaWeek')) {
    $('#mobile_calendar_toolbar_date').text(date.format('MMMM YYYY'));
    $('#mobile_calendar_toolbar_day').text('');
  } else {
    $('#mobile_calendar_toolbar_date').text(date.format('MMM D, YYYY'));
    $('#mobile_calendar_toolbar_day').text(date.format('dddd'));
  }

  if (is_mobile_viewport()) {
    $('.etar-calendar-view').each(function() {
      var active = $(this).attr('data-etar-view') === view_name;
      $(this).toggleClass('active', active)
        .attr('aria-pressed', active ? 'true' : 'false')
        .attr('aria-checked', active ? 'true' : 'false');
    });
  }
};

var insert_mobile_previous_events_row = function insert_mobile_previous_events_row(view) {
  var $calendar = $('#calendar_view');
  var current_view = view || $calendar.fullCalendar('getView');

  $calendar.find('.mobile-calendar-previous-events').remove();

  if (!is_mobile_viewport() || current_view === undefined || current_view.name !== 'customizable_list') {
    return;
  }

  var $table_body = $calendar.find('.fc-list-table tbody').first();

  if ($table_body.length === 0) {
    var $empty_list = $calendar.find('.fc-list-empty-wrap2').first();

    if ($empty_list.length > 0) {
      var $empty_control = $('<div/>', {
        'class': 'mobile-calendar-previous-events mobile-calendar-previous-events-empty',
        role: 'button',
        tabindex: '0',
        'aria-label': 'Show previous events'
      })
        .append($('<span/>', {
          'class': 'mobile-calendar-previous-events-icon'
        }).append($('<i/>', {
          'class': 'fa fa-chevron-up',
          'aria-hidden': 'true'
        })))
        .append($('<span/>', {
          'class': 'mobile-calendar-previous-events-title',
          text: 'Previous events'
        }))
        .append($('<span/>', {
          'class': 'mobile-calendar-previous-events-subtitle',
          text: 'Tap to show older events'
        }));

      bind_mobile_previous_events_control($empty_control);
      $empty_list.prepend($empty_control);
    }

    return;
  }

  var $row = $('<tr/>', {
    'class': 'fc-list-item mobile-calendar-previous-events',
    role: 'button',
    tabindex: '0',
    'aria-label': 'Show previous events'
  });

  $('<td/>', {
    'class': 'fc-list-item-marker'
  })
    .append($('<span/>', {
      'class': 'fc-event-dot mobile-calendar-previous-events-icon'
    }).append($('<i/>', {
      'class': 'fa fa-chevron-up',
      'aria-hidden': 'true'
    })))
    .appendTo($row);

  $('<td/>', {
    'class': 'fc-list-item-title'
  })
    .append($('<a/>', {
      href: '#',
      text: 'Previous events'
    }))
    .appendTo($row);

  $('<td/>', {
    'class': 'fc-list-item-time',
    text: 'Tap to show older events'
  }).appendTo($row);

  bind_mobile_previous_events_control($row);

  $table_body.prepend($row);
};

var bind_mobile_previous_events_control = function bind_mobile_previous_events_control($control) {
  $control.on('click keydown', function(e) {
    if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') {
      return;
    }

    e.preventDefault();
    show_mobile_previous_events();
  });
};

var show_mobile_previous_events = function show_mobile_previous_events() {
  var $calendar = $('#calendar_view');
  var current_date = $calendar.fullCalendar('getDate');

  if (!current_date || !moment.isMoment(current_date)) {
    return;
  }

  mobile_calendar_previous_event_days += mobile_previous_events_step_days();
  $calendar.fullCalendar('gotoDate', current_date);
};

var show_calendar_datepicker = function show_calendar_datepicker() {
  var $datepicker = is_mobile_viewport() ? mobile_calendar_datepicker() : $('#datepicker_fullcalendar');

  if ($datepicker.length === 0) {
    return;
  }

  var current_date = $('#calendar_view').fullCalendar('getDate').toDate();
  $datepicker.datepicker('setDate', current_date);
  $datepicker.datepicker('show');

  if (is_mobile_viewport()) {
    window.setTimeout(function() {
      $('#ui-datepicker-div')
        .addClass('mobile-calendar-datepicker')
        .css({
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          zIndex: 3200
        });
    }, 0);
  }
};

var mobile_calendar_datepicker = function mobile_calendar_datepicker() {
  var $datepicker = $('#mobile_datepicker_fullcalendar');

  if ($datepicker.length > 0) {
    return $datepicker;
  }

  $datepicker = $('<input/>', {
    type: 'text',
    id: 'mobile_datepicker_fullcalendar',
    'aria-hidden': 'true',
    tabindex: '-1'
  })
    .css({
      position: 'fixed',
      width: '1px',
      height: '1px',
      opacity: 0,
      pointerEvents: 'none',
      top: '50%',
      left: '50%'
    })
    .appendTo('body')
    .datepicker({
      changeYear: true,
      closeText: t('labels', 'cancel'),
      onSelect: function(date, text) {
        goto_datepicker_selection($(this));
      }
    });

  return $datepicker;
};

var goto_datepicker_selection = function goto_datepicker_selection($datepicker) {
  var d = $datepicker.datepicker('getDate');

  if (d) {
    mobile_calendar_previous_event_days = 0;
    $('#calendar_view').fullCalendar('gotoDate', d);
  }
};

var add_refresh_button = function add_refresh_button() {
  if ($('#button-refresh').length > 0 || $('#calendar_view div.fc-right').length === 0) {
    return;
  }

  $('<button id="button-refresh" class="btn btn-default" title="' + t('labels', 'refresh') + '" aria-label="' + t('labels', 'refresh') + '">' +
    '<i class="fa fa-refresh" aria-hidden="true"></i>' +
    '<span class="button-label">' + t('labels', 'refresh') + '</span></button>')
    .appendTo('#calendar_view div.fc-right')
    .on('click', function() {
      update_calendar_list(true);
    })
    .before('<span class="fc-header-space">');
};

/**
 * Used to show error messages
 */

var show_error = function show_error(title, message) {
  // Hide loading indicator
  loading(false);

  $('#popup').freeow(title, message,
    {
      classes: ['popup_error'],
      autoHide: true,
      // [C-10] Unified toast DOM (design-language §7.2): fa glyph instead of
      // the PNG .icon span; classes/autoHide/delays/styles stay byte-kept
      // (D2-05), and title/message interpolation stays raw for parity with
      // the vendored default template (D2-14).
      template: function(toast_title, toast_message) {
        return '<div class="popup_error" role="status"><div class="background"><span class="toast-glyph" aria-hidden="true"><i class="fa fa-exclamation-circle"></i></span><div class="content"><h2>' + toast_title + '</h2><p>' + toast_message + '</p></div></div><span class="close" aria-hidden="true"></span></div>';
      },
      showStyle: {
        opacity: 1,
        left: 0
      },
      hideStyle: {
        opacity: 0,
        left: '400px'
      }
    });
};

/**
 * Used to show success messages
 */


var show_success = function show_success(title, message) {
  $('#popup').freeow(title, message,
    {
      classes: ['popup_success'],
      autoHide: true,
      autoHideDelay: 2000,
      // [C-10] Unified toast DOM (design-language §7.2); see show_error.
      template: function(toast_title, toast_message) {
        return '<div class="popup_success" role="status"><div class="background"><span class="toast-glyph" aria-hidden="true"><i class="fa fa-check-circle"></i></span><div class="content"><h2>' + toast_title + '</h2><p>' + toast_message + '</p></div></div><span class="close" aria-hidden="true"></span></div>';
      },
      showStyle: {
        opacity: 1,
        left: 0
      },
      hideStyle: {
        opacity: 0,
        left: '400px'
      }
    });
};

var should_ignore_event_load_error = function should_ignore_event_load_error(jqXHR, textStatus) {
  return textStatus === 'abort' || (jqXHR !== undefined && jqXHR.status === 0);
};

// Defect 2 resilience: surfaces a per-calendar partial-data warning through
// the existing freeow toast container without breaking the calendar view.
// De-duplicates by calendar so a re-fetch does not stack toasts.
// [F-08] The toast is humanized: the raw entry.status (HTTP code),
// entry.message (protocol error incl. internal URLs) and the href (a
// calendar UUID) are never interpolated into user-facing text. Instead the
// href resolves to the calendar's display name from the list DOM, falling
// back to "one of your calendars".
var calendar_partial_error_keys = {};
var calendar_display_name_for_href = function calendar_display_name_for_href(href) {
  var target = String(href || '').replace(/\/+$/, '');
  var found = '';
  $('div.calendar_list li.available_calendar').each(function() {
    var $li = $(this);
    var liUrl = String($li.attr('data-calendar-url') || '').replace(/\/+$/, '');
    if (liUrl && liUrl === target) {
      found = $.trim($li.find('span.text').first().text());
      return false;
    }
  });
  return found;
};
var show_calendar_partial_errors = function show_calendar_partial_errors(calendar, errors) {
  if (!errors || !errors.length) {
    return;
  }
  var anyShown = false;
  errors.forEach(function(entry) {
    var href = (entry && entry.calendar) || calendar;
    var key = href;
    if (calendar_partial_error_keys[key]) {
      return;
    }
    calendar_partial_error_keys[key] = true;
    anyShown = true;
    var name = calendar_display_name_for_href(href);
    var who = name ? '"' + name + '"' : 'one of your calendars';
    $('#popup').freeow("Couldn't load some events",
      'Some events from ' + who + ' couldn\'t be loaded. Check your connection and try again.',
      {
        classes: ['popup_error'],
        autoHide: true,
        autoHideDelay: 6000,
        showStyle: { opacity: 1, left: 0 },
        hideStyle: { opacity: 0, left: '400px' }
      });
  });
  if (anyShown) {
    // [F-08] Distinct failed-load state: the empty-state copy must not claim
    // the calendar is empty after a failed load (mobile.js + caldaver-mobile.less)
    document.body.classList.add('calendar-load-failed');
  }
};

/**
 * Sends a form via AJAX.
 *
 * Parameters:
 *
 *  form_object: form element object. Used to get the action URL and to perform
 *               checks on required fields
 *  data: data to be sent
 *  success: success callback
 *  exception: exception callback
 *  error: error callback
 *
 */
var send_form = function send_form(params) {
  var url;

  var formObj = params.form_object;
  var data = params.data;
  var successFunc = params.success || function() {};
  var exceptionFunc = params.exception || function() {};
  var errorFunc = params.error || function(message) {
      show_error(t('messages', 'error_oops'), message);
  };

  if (formObj instanceof jQuery) {
    url = $(formObj).attr('action');
    if (!check_required_fields(formObj)) {
      loading(false);
      show_error(t('messages', 'error_empty_fields'), '');
      return;
    }
  } else {
    url = formObj.url;
    data = formObj.data;
  }

  // Mask body
  loading(true);

  var sendform_ajax_req = $.ajax({
    url: url,
    cache: false,
    type: 'POST',
    data: data,
    dataType: 'json'
  });

  sendform_ajax_req.then(function() {
    loading(false);
  });

  sendform_ajax_req.fail(function(jqXHR, textStatus, errorThrown) {
    // Not a JSON response
    if (jqXHR.getResponseHeader('content-type').indexOf('json') === -1) {
      console.log(jqXHR.responseText);
      show_error(t('messages', 'error_interfacefailure'), t('messages', 'error_oops'));
      errorFunc('');
      return;
    }

    // jQuery doesn't handle JSON for responses with 4xx or 5xx codes
    var data = $.parseJSON(jqXHR.responseText);

    if (data.result === 'EXCEPTION') {
      exceptionFunc(data.message);
    }

    if (data.result === 'ERROR') {
      errorFunc(data.message);
    }
  });

  sendform_ajax_req.done(function(data, textStatus, jqXHR) {
    if (data.result !== 'SUCCESS') {
      show_error(t('messages', 'internal_server_error'), '');
      errorFunc('');
      return;
    }

    successFunc(data.message);
  });
};


/**
 * [M-041] Inline field validation. Walks the form looking for the first
 * invalid field (per HTML5 + a few custom checks) and applies aria-invalid
 * + a .form-error helper. Returns true if valid, false otherwise.
 */
var validateFormInline = function validateFormInline($form) {
  if (!$form || $form.length === 0) {
    return true;
  }
  // Clear any previous error state.
  $form.find('input, select, textarea').removeAttr('aria-invalid');
  $form.find('.form-error').remove();
  var firstInvalid = null;
  $form.find('input, select, textarea').each(function() {
    var $el = $(this);
    if ($el.prop('disabled')) {
      return;
    }
    // Skip hidden fields and types we don't validate client-side.
    var type = ($el.attr('type') || '').toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button') {
      return;
    }
    var value = ($el.val() || '').toString().trim();
    var required = $el.prop('required') || $el.attr('aria-required') === 'true';
    if (required && !value) {
      $el.attr('aria-invalid', 'true');
      firstInvalid = firstInvalid || $el;
      return;
    }
    if (type === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      $el.attr('aria-invalid', 'true');
      firstInvalid = firstInvalid || $el;
    }
  });
  if (firstInvalid) {
    try { firstInvalid.focus(); } catch (e) { /* ignore */ }
    return false;
  }
  return true;
};


/**
 * Generates a dialog
 *
 * Parameters:
 *
 *  template: dust.js template name
 *  data: data to be passed to the template
 *  title: dialog title
 *  buttons: list of buttons
 *  divname: div where the dialog will be placed at
 *  width: dialog width
 *  pre_func: function to be called before showing the dialog
 */

var show_dialog = function show_dialog(params) {

  var template = params.template;
  var data = params.data;
  var title = params.title;
  var buttons = params.buttons;
  var divname = params.divname;
  var width = params.width;
  var pre_func = params.pre_func;
  var dialog_width = mobile_safe_dialog_width(width);
  var dialog_min_width = Math.min(dialog_width, 280);

  render_template(template, data, function(out) {
    $('body').append(out);
    $('#' + divname).dialog({
      autoOpen: true,
      buttons: buttons,
      title: title,
      width: dialog_width,
      minWidth: dialog_min_width,
      modal: true,
      open: function(event, ui) {
        if (pre_func !== undefined) {
          pre_func();
        }
        $('#' + divname).dialog('option', 'position', 'center');
        $(this).dialog('widget').css({
          maxWidth: 'calc(100vw - 24px)'
        });
        var buttons = $(event.target).parent().find('.ui-dialog-buttonset').children();
        add_button_icons(buttons);
        // [H-01 r2] Verb glyphs as AT-hidden elements (was CSS ::before content)
        add_dialog_button_glyphs(buttons);
        // [T-3] Tag the Enter-target button (marked .cd-enter-target in the
        // dialog's button array) with data-primary; the Enter handler and
        // the summary guard below key off that attribute instead of the
        // first child, so destructive buttons can trail/lead safely.
        buttons.filter('.cd-enter-target').attr('data-primary', 'true');
        blur_mobile_dialog_input();

        var $widget = $(this).dialog('widget');
        var $focusable = $widget.find('a[href], area[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])');
        if ($focusable.length > 0) {
          $focusable.first().focus();
        }
        $widget.on('keydown.focusTrap', function(e) {
          if (e.keyCode !== $.ui.keyCode.TAB) {
            return;
          }
          var $tabbable = $(this).find('a[href], area[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])');
          if ($tabbable.length === 0) {
            return;
          }
          var firstEl = $tabbable.first()[0];
          var lastEl = $tabbable.last()[0];
          if (e.shiftKey) {
            if (document.activeElement === firstEl) {
              e.preventDefault();
              lastEl.focus();
            }
          } else {
            if (document.activeElement === lastEl) {
              e.preventDefault();
              firstEl.focus();
            }
          }
        });

        // [E1] Enter-to-save: when the user presses Enter (without Shift)
        // inside a single-line input within the dialog, trigger the primary
        // button. Skip textareas (Enter should insert a newline), buttons
        // themselves (their default click fires), and links.
        // [T-3] The primary button is the one tagged .cd-enter-target in the
        // dialog's button array (tagged data-primary on open). No first-child
        // fallback: a destructive dialog that forgets .cd-enter-target must
        // not get Enter=destructive. preventDefault stays unconditional so
        // <form> dialogs never implicit-submit.
        $widget.on('keydown.enterSave', 'input:not([type="button"]):not([type="submit"]):not(button)', function(e) {
          if (e.keyCode !== $.ui.keyCode.ENTER) {
            return;
          }
          if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) {
            return;
          }
          var $pane = $widget.find('.ui-dialog-buttonpane .ui-dialog-buttonset');
          var $primary = $pane.find('[data-primary]');
          e.preventDefault();
          if ($primary.length > 0) {
            $primary.trigger('click');
          }
        });
      },
      close: function(ev, ui) {
        $(this).dialog('widget').off('keydown.focusTrap');
        $(this).remove();
      }
    });
  });
};

var mobile_safe_dialog_width = function mobile_safe_dialog_width(requested_width) {
  var fallback_width = 400;
  var min_usable_width = 280;
  var viewport_width = $(window).width();
  var max_width = Math.max(min_usable_width, viewport_width - 24);

  return Math.min(requested_width || fallback_width, max_width);
};

var blur_mobile_dialog_input = function blur_mobile_dialog_input() {
  if (!is_mobile_viewport()) {
    return;
  }

  window.setTimeout(function() {
    var active_element = document.activeElement;

    if ($(active_element).is('input, textarea, select')) {
      active_element.blur();
    }
  }, 0);
};

/**
 * Destroys a dialog
 */
var destroy_dialog = function destroy_dialog(name) {
  $(name).dialog('close');
  $(name).dialog('destroy');
  $(name).remove();
};

/*
 * [T-7] Styled replacement for window.confirm(): a jQuery-UI modal built
 * from confirm_dialog.dust with the alert recipe (icon chip + message) and
 * the .cd-btn button system. The confirm verb button carries .cd-enter-target
 * (Enter = confirm); Cancel trails as the safe default. No focus trap here —
 * the jQuery-UI modal provides it, same as every other dialog.
 */
var show_confirm = function show_confirm(params) {
  destroy_dialog('#confirm_dialog');
  render_template('confirm_dialog', {
    message: params.message,
    danger: params.danger === true
  }, function(out) {
    $('body').append(out);
    $('#confirm_dialog').dialog({
      autoOpen: true,
      modal: true,
      width: mobile_safe_dialog_width(400),
      title: params.title || '',
      buttons: [
        { 'text': params.confirm_text, 'class': (params.danger ? 'cd-btn cd-btn-danger' : 'cd-btn cd-btn-primary') + ' cd-enter-target',
          'click': function() { destroy_dialog('#confirm_dialog'); params.on_confirm(); } },
        { 'text': params.cancel_text || t('labels', 'cancel'), 'class': 'cd-btn cd-btn-secondary',
          'click': function() { destroy_dialog('#confirm_dialog'); } }
      ],
      close: function() { $(this).remove(); }
    });
    add_dialog_button_glyphs($('#confirm_dialog').parent().find('.ui-dialog-buttonset').children());
  });
};

/**
 * Sets datepicker options
 */
var set_default_datepicker_options = function set_default_datepicker_options() {
  $.datepicker.setDefaults({constrainInput: true});
  $.datepicker.setDefaults({dateFormat: CaldaverDateAndTime.datepickerFormat[CaldaverUserPrefs.date_format]});
};

/**
 * Sets a minDate on passed elements, which already are datepickers
 */
var set_mindate = function set_mindate(mindate, datepickers) {
  var desired_date = mindate;

  if (moment.isMoment(mindate)) {
    desired_date = mindate.toDate();
  }

  $.each(datepickers, function (i, element) {
    element.datepicker('option', 'minDate', desired_date);
  });
};


/**
 * Opens a dialog for editing/creating an event.
 * Detects if this is a new event checking if an 'id' is present
 * TODO: check for rrule/recurrence-id
 *
 * @param Object data The event data
 */
var open_event_edit_dialog = function open_event_edit_dialog(event) {
  var is_new = false;
  var title = t('labels', 'editevent');

  if (event.id === undefined) {
    is_new = true;
  }

  // Clone original object
  // TODO use a better approach (lodash.clone?)
  event = jQuery.extend(true, {}, event);

  // Deal with events not from Fullcalendar (i.e. directly from backend)
  if (event.start != undefined && !(event.start instanceof moment)) {
    event.start = moment(event.start);
  }

  if (event.end != undefined && !(event.end instanceof moment)) {
    event.end = moment(event.end);
  }

  // Event creation
  if (is_new) {
    title = t('labels', 'createevent');

    if (event.view == 'month') {
      event.start = CaldaverDateAndTime.approxNearest(event.start);
      event.end = CaldaverDateAndTime.approxNearest(event.end).add(1, 'hours');
    }
  }

  // Adapt end when editing all day events. Fullcalendar uses exclusive ends,
  // so the real end date for all day events has to be altered here
  if (!is_new && event.allDay === true) {
    var adapted_end = moment(event.end);
    adapted_end.subtract(1, 'days');
    event.end = adapted_end;
  }

  // end can be null if the iCalendar resource was defined with DTSTART <= DTEND
  event.end = CaldaverDateAndTime.endDate(event);

  // All day events have start_time = end_time = 00:00. Set them to something
  // more sensible to have an initial value on each
  if (event.allDay === true) {
      event.start = CaldaverDateAndTime.approxNearest(event.start);
      event.end = CaldaverDateAndTime.approxNearest(event.end).add(1, 'hours');
  }

  // Use default calendar
  if (event.calendar === undefined) {
    event.calendar = CaldaverUserPrefs.default_calendar;
  }

  // Recurrence instances: allow modifying recurrence rules or calendar only
  // on the base event
  if (event.rrule !== undefined && event.recurrence_id !== undefined) {
    event.fixed_calendar = true;
    event.fixed_repeat_rule = true;
  }

  // The form fields are wall-clock strings in this zone; formatting the
  // initial values in the same zone keeps save (generate_iso8601_values)
  // from shifting them when the form zone differs from the device zone.
  var form_tz = event.timezone || calendar_timezone();

  $.extend(
    event,
    {
      applyid: 'event_edit_form',
      frm: {
        action: CaldaverConf.base_app_url + 'events/save',
        method: 'post'
      },
      calendars: calendar_list(),
      timezone: form_tz,
      available_timezones: timezone_select_options(form_tz),

      // Dates and times
      start_date: CaldaverDateAndTime.extractDate(event.start, form_tz),
      start_time: CaldaverDateAndTime.extractTime(event.start, form_tz),
      end_date: CaldaverDateAndTime.extractDate(event.end, form_tz),
      end_time: CaldaverDateAndTime.extractTime(event.end, form_tz),

      // RRule constants for frequency
      // We can't do the same with weekdays, as RRule.MO - .SU don't have
      // just integer values
      yearly: RRule.YEARLY,
      monthly: RRule.MONTHLY,
      weekly: RRule.WEEKLY,
      daily: RRule.DAILY
    }
  );

  var button_save = {
    'text': t('labels', 'save'),
    'class': 'cd-btn cd-btn-primary cd-enter-target',
    'click': function() {
      // [M-041] Inline field validation. Falls through to the network
      // submit when all required fields are present.
      if (typeof validateFormInline === 'function' && !validateFormInline($('#event_edit_form'))) {
        return;
      }
      var event_fields = $('#event_edit_form').serializeObject();

      // Serialize reminders into reminders_json
      var reminders = [];
      var counts = event_fields.reminders && event_fields.reminders.count;
      var units = event_fields.reminders && event_fields.reminders.unit;
      if (Array.isArray(counts) && Array.isArray(units)) {
        for (var i = 0; i < counts.length; i++) {
          reminders.push({
            count: parseInt(counts[i], 10) || 0,
            unit: units[i] || 'minutes',
            related: 'START'
          });
        }
      }
      event_fields.reminders_json = JSON.stringify(reminders);

      event_fields.timezone = event_fields.timezone || calendar_timezone();

      send_form({
        form_object: $('#event_edit_form'),
        data: event_fields,
        success: function(affected_calendars) {
          // Reload only affected calendars
          var total = affected_calendars.length;
          for (var i=0;i<total;i++) {
            reload_event_source(affected_calendars[i]);
          }

          destroy_dialog('#event_edit_dialog');
        },
        exception: function(error) {
          // Validation error
          show_error(t('messages', 'error_invalidinput'), error);
        }
      });
    }
  };

  var button_cancel = {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary',
    'click': function() { destroy_dialog('#event_edit_dialog'); }
  };

  var buttons = [ button_cancel, button_save ];

  show_dialog({
    template: 'event_edit_dialog',
    data: event,
    title: title,
    buttons: buttons,
    divname: 'event_edit_dialog',
    width: 560,
    pre_func: function() {
      if (!is_mobile_viewport()) {
        $('#event_edit_dialog').find('input.summary').focus();
      }
      handle_date_and_time('#event_edit_dialog', event);
      CaldaverRepeat.handleForm($('#tabs-recurrence'));

      if (event.rrule !== undefined && event.rrule !== '') {
        CaldaverRepeat.setRepeatRuleOnForm(event.rrule, $('#tabs-recurrence'));
      }

      // [T-6] The repeat section is a collapsed <details>; mirror the
      // human-readable rule into the summary hint so the collapsed state
      // stays informative.
      var syncRepeatHint = function syncRepeatHint() {
        $('#event_edit_dialog [data-disclosure="repeat"] .disclosure-state-hint')
          .text($('#repeat_explanation').text());
      };
      $('#event_edit_form').on('change', syncRepeatHint);
      syncRepeatHint();

      // Reminders
      reminders_manager();

      // [E35] [E10] Wire the summary input to toggle the Save button's
      // disabled state and to drive the character counter.
      bind_event_summary_guard('#event_edit_dialog');

      // [E34] Auto-grow the description textarea.
      bind_autogrow_textarea('#event_edit_dialog textarea.autogrow');

      // [E36] Alt+A toggles the all-day checkbox from anywhere in the
      // dialog (helpful on small screens where the checkbox is far below
      // the summary input).
      $('#event_edit_dialog').on('keydown.altA', function(e) {
        if (e.altKey && (e.key === 'a' || e.key === 'A' || e.keyCode === 65)) {
          var $allday = $(this).find('input.allday');
          if ($allday.length) {
            e.preventDefault();
            $allday.prop('checked', !$allday.prop('checked')).trigger('change');
          }
        }
      });
    }
  });
};


/*
 * [E35] [E10] Disables the primary Save button (the dialog's [data-primary]
 * button — see the show_dialog factory) while the summary input is empty, and
 * keeps any <span class="char-counter" data-for="summary"> in sync with the
 * input's remaining character count. No-op when the elements aren't present.
 */
var bind_event_summary_guard = function bind_event_summary_guard(dialog_selector) {
  var $dialog = $(dialog_selector);
  if ($dialog.length === 0) {
    return;
  }
  var $summary = $dialog.find('input.summary');
  if ($summary.length === 0) {
    return;
  }
  var $widget = $dialog.dialog('widget');
  var $primary = $widget.find('.ui-dialog-buttonset [data-primary]');
  var $counter = $dialog.find('.char-counter[data-for="summary"]');
  var maxLength = parseInt($summary.attr('maxlength'), 10) || 0;

  var sync = function sync() {
    var val = ($summary.val() || '').toString();
    if ($primary.length) {
      $primary.prop('disabled', val.trim().length === 0)
              .toggleClass('ui-state-disabled', val.trim().length === 0)
              .attr('aria-disabled', val.trim().length === 0 ? 'true' : 'false');
    }
    if ($counter.length) {
      if (maxLength > 0) {
        $counter.text((maxLength - val.length) + ' / ' + maxLength);
      } else {
        $counter.text(val.length);
      }
    }
  };

  $summary.on('input.summaryGuard', sync);
  sync();
};

/*
 * [E34] Auto-grows a textarea to fit its contents up to a sensible max.
 * Listens to 'input' events and adjusts the height attribute. No-op if
 * jQuery or the element isn't present.
 */
var bind_autogrow_textarea = function bind_autogrow_textarea(selector) {
  $(selector).each(function() {
    var $ta = $(this);
    var maxHeight = 400;
    var adjust = function adjust() {
      $ta.css('height', 'auto');
      var proposed = $ta[0].scrollHeight;
      $ta.css('height', Math.min(proposed, maxHeight) + 'px');
    };
    $ta.on('input.autogrow', adjust);
    // Run once on init to size to existing content.
    try { adjust(); } catch (e) { /* ignore */ }
  });
};


/*
 * Sets up date and time fields
 */

var handle_date_and_time = function handle_date_and_time(where, data) {

  var $start_time = $(where).find('input.start_time');
  var $end_time = $(where).find('input.end_time');
  var $start_date = $(where).find('input.start_date');
  var $end_date = $(where).find('input.end_date');
  var $repeat_until = $('#repeat_until');
  var $allday = $(where).find('input.allday');

  $start_time.timepicker(CaldaverDateAndTime.timepickerSettings[CaldaverUserPrefs.time_format]);
  $end_time.timepicker(CaldaverDateAndTime.timepickerSettings[CaldaverUserPrefs.time_format]);
  $start_date.datepicker(
      {
        onSelect: function(dateText, inst) {
          // End date can't be previous to start date
          set_mindate(
              $(this).datepicker('getDate'),
              [ $end_date, $repeat_until ]
          );

          generate_iso8601_values($(where));
        }
      });
  $end_date.datepicker();
  $repeat_until.datepicker();

  // First time datepicker is run we need to set minDate on end date
  set_mindate(data.start_date,
      [ $end_date, $repeat_until ]
      );

  // All day checkbox
  $(where).on('change', 'input.allday', function() {
    if ($(this).prop('checked')) {
      $start_time.prop('required', false);
      $end_time.prop('required', false);

      $start_time.hide();
      $end_time.hide();
      // [M-036] Show the all-day range row.
      var $range = $(where).find('#event_all_day_range');
      if ($range.length) {
        $range.prop('hidden', false);
      }
      // [M-033] Hide the duration pill row when allday is on.
      var $pills = $(where).find('#event_duration_pills');
      if ($pills.length) {
        $pills.prop('hidden', true);
      }
    } else {
      $start_time.prop('required', true);
      $end_time.prop('required', true);

      $start_time.show();
      $end_time.show();
      var $range = $(where).find('#event_all_day_range');
      if ($range.length) {
        $range.prop('hidden', true);
      }
      var $pills = $(where).find('#event_duration_pills');
      if ($pills.length) {
        $pills.prop('hidden', false);
      }
    }

    generate_iso8601_values($(where));
  });

  // [M-033] Duration pill quick-adjusters. Each button shifts the end
  // time by the given delta and re-renders. The label between the buttons
  // reflects the current duration.
  function formatDuration(mins) {
    if (typeof mins !== 'number' || isNaN(mins) || mins < 0) {
      mins = 0;
    }
    var h = Math.floor(mins / 60);
    var m = Math.floor(mins % 60);
    if (h > 0) {
      return h + 'h ' + m + 'm';
    }
    return m + 'm';
  }
  function refreshDurationLabel() {
    var $label = $(where).find('#event_duration_label');
    if ($label.length === 0) {
      return;
    }
    var mins = calculate_event_duration();
    $label.text(formatDuration(mins));
  }
  $(where).on('click', '.event-duration-pill[data-delta]', function() {
    var delta = parseInt($(this).attr('data-delta'), 10);
    if (!delta || isNaN(delta)) {
      return;
    }
    var $start_time = $(where).find('input.start_time');
    var $end_time = $(where).find('input.end_time');
    var $start_date = $(where).find('input.start_date');
    var $end_date = $(where).find('input.end_date');
    // Parse current start with date and time
    var startStr = ($start_date.val() || '') + ' ' + ($start_time.val() || '');
    var endStr = ($end_date.val() || '') + ' ' + ($end_time.val() || '');
    var tz = form_timezone(where);
    // Parse the field wall-clock strings with an explicit format so
    // moment-timezone never falls back to reading them as UTC (audit F-01)
    var start = CaldaverDateAndTime.parseWallClock(startStr, CaldaverDateAndTime.wallClockFormat(), tz);
    var end = CaldaverDateAndTime.parseWallClock(endStr, CaldaverDateAndTime.wallClockFormat(), tz);
    if (!start || !end) {
      return;
    }
    // Apply delta to the end, preserve duration
    end.add(delta, 'minutes');
    // If new end is before start, also bump start
    if (end.isBefore(start)) {
      start.add(delta, 'minutes');
    }
    $end_date.val(CaldaverDateAndTime.extractDate(end, tz));
    $end_time.val(CaldaverDateAndTime.extractTime(end, tz));
    $start_date.val(CaldaverDateAndTime.extractDate(start, tz));
    $start_time.val(CaldaverDateAndTime.extractTime(start, tz));
    generate_iso8601_values($(where));
    refreshDurationLabel();
  });
  // Update the duration label whenever start or end time changes.
  $(where).on('change', 'input.start_time, input.end_time, input.start_date, input.end_date', function() {
    window.setTimeout(refreshDurationLabel, 0);
  });

  // [M-036] All-day range quick-pick. Tapping a chip sets the end date to
  // start_date + (range - 1) days. All-day events use exclusive ends in
  // FullCalendar, so +1 day is "same day".
  $(where).on('click', '.all-day-range button[data-range]', function() {
    var days = parseInt($(this).attr('data-range'), 10);
    if (!days || isNaN(days)) {
      return;
    }
    var $start_date = $(where).find('input.start_date');
    var $end_date = $(where).find('input.end_date');
    var startStr = $start_date.val();
    if (!startStr) {
      return;
    }
    var tz = form_timezone(where);
    var start = CaldaverDateAndTime.parseWallClock(startStr, CaldaverDateAndTime.dateOnlyFormat(), tz);
    if (!start) {
      return;
    }
    var end = start.clone().add(days - 1, 'days');
    $end_date.val(CaldaverDateAndTime.extractDate(end, tz));
    generate_iso8601_values($(where));
  });

  // Update status
  $allday.trigger('change');
  refreshDurationLabel();

  // Preserve start->end duration
  $(where)
    .on('change', 'input.start_time', function(event) {
      var start = CaldaverDateAndTime.getMoment(
          $('#start').val(),
          form_timezone(where)
      );
      var duration = $end_time.data('duration');

      var new_end = start.add(duration, 'minutes');

      $end_date.val(CaldaverDateAndTime.extractDate(new_end, form_timezone(where)));
      $end_time.val(CaldaverDateAndTime.extractTime(new_end, form_timezone(where)));
      generate_iso8601_values($(where));
    })

    .on('change', 'input.end_time', function(event) {
      $end_time.data('duration', calculate_event_duration());
    });

    // Update start/end times
    $('input.date, input.time, select[name="timezone"]').on('change', function(event) {
      generate_iso8601_values($(where));
    });

    // Update repeat rule UNTIL time (start_time) or format (allday)
    $(where).on('change', 'input.start_time, input.allday', function(event) {
      CaldaverRepeat.regenerate();
    });

    // First start/end generation
    generate_iso8601_values($(where));

    // Calculate initial event duration
    $end_time.data('duration', calculate_event_duration());
};

/**
 * Calculates the duration of an event
 */
var calculate_event_duration = function calculate_event_duration() {
  var start = CaldaverDateAndTime.getMoment(
      $('#start').val(),
      form_timezone('#event_edit_dialog')
  );
  var end = CaldaverDateAndTime.getMoment(
      $('#end').val(),
      form_timezone('#event_edit_dialog')
  );

  var result = end.diff(start, 'minutes');

  if (result < 0) {
    result *= -1;
  }

  return result;
};

// Triggers a dialog for creating calendars
var calendar_create_dialog = function calendar_create_dialog() {

  var form_url = CaldaverConf.base_app_url + 'calendars/save';
  var title = t('labels', 'newcalendar');

  var data = {
    applyid: 'calendar_create_form',
    frm: {
      action: form_url,
      method: 'post'
    }
  };

  var buttons = [
  {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary',
    'click': function() { destroy_dialog('#calendar_create_dialog'); }
  },
  {
    'text': t('labels', 'create'),
    'class': 'cd-btn cd-btn-primary cd-enter-target',
    'click': function() {
      // [E14] Inline field validation before submitting the create form.
      if (typeof validateFormInline === 'function' && !validateFormInline($('#calendar_create_form'))) {
        return;
      }
      var calendar_data = $('#calendar_create_form').serialize();

      send_form({
        form_object: $('#calendar_create_form'),
        data: calendar_data,
        success: function(data) {
          update_calendar_list(false);
          destroy_dialog('#calendar_create_dialog');
        },
        exception: function(data) {
          show_error(t('messages', 'error_invalidinput'), data);
        }
      });
    }
  }
  ];

  show_dialog({
    template: 'calendar_create_dialog',
    data: data,
    title: title,
    buttons: buttons,
    divname: 'calendar_create_dialog',
    width: 400,
    pre_func: function() {
      bind_color_field('#calendar_create_dialog');
    }
  });
};

// Triggers a dialog for editing calendars
var calendar_modify_dialog = function calendar_modify_dialog(calendar_obj) {

  var form_url = CaldaverConf.base_app_url + 'calendars/save';
  var title = t('labels', 'modifycalendar');

  var data = calendar_obj;
  $.extend(data, {
    applyid: 'calendar_modify_form',
    frm: {
      action: form_url,
      method: 'post'
    }
  });

  if (CaldaverConf.show_public_caldav_url === true) {
    data.public_url = CaldaverConf.caldav_public_base_url + data.url;
  }

  // Buttons for modification dialog. [T-3] Destructive Delete leaves the
  // button pane for an in-template danger zone (.calendar-delete-trigger);
  // the safe default (Cancel) is no longer the Enter target — Save is.
  var buttons_and_actions =
    [
      {
        'text': t('labels', 'cancel'),
        'class': 'cd-btn cd-btn-secondary',
        'click': function() { destroy_dialog('#calendar_modify_dialog'); }
      },
      {
        'text': t('labels', 'save'),
        'class': 'cd-btn cd-btn-primary cd-enter-target',
        'click': function() {

          // [E15] Inline field validation before submitting the modify form.
          if (typeof validateFormInline === 'function' && !validateFormInline($('#calendar_modify_form'))) {
            return;
          }

          var calendar_data = $('#calendar_modify_form').serialize();

          send_form({
            form_object: $('#calendar_modify_form'),
            data: calendar_data,
            success: function(data) {
              destroy_dialog('#calendar_modify_dialog');
              // TODO remove specific calendar and update only its events
              update_calendar_list(false);
            },
            exception: function(data) {
              // Problem with form data
              show_error(t('messages', 'error_invalidinput'), data);
            }
          });
        }
      }
    ];

  show_dialog({
    template: 'calendar_modify_dialog',
    data: data,
    title: title,
    buttons: buttons_and_actions,
    divname: 'calendar_modify_dialog',
    width: 440,
    pre_func: function() {
      bind_color_field('#calendar_modify_dialog');

      // [T-3] The danger zone inside the template opens the delete dialog
      // (which destroys the modify dialog first, see calendar_delete_dialog).
      $('#calendar_modify_dialog').on('click', '.calendar-delete-trigger', function() {
        calendar_delete_dialog(calendar_obj);
      });

      if (CaldaverConf.enable_calendar_sharing === true && data.is_shared !== true) {
        shares_manager();
      }
    }
  });
};


/**
 * Shows the 'Delete calendar' dialog
 */
var calendar_delete_dialog = function calendar_delete_dialog(calendar_obj) {
  destroy_dialog('#calendar_modify_dialog');
  var form_url = CaldaverConf.base_app_url + 'calendars/delete';
  var title = t('labels', 'deletecalendar');

  var data = calendar_obj;
  $.extend(data, {
    applyid: 'calendar_delete_form',
    frm: {
      action: form_url,
      method: 'post'
    }
  });

  var buttons = [
  {
    // [T-4] Specific verb ("Delete"), not "Yes" — labels.yes was a visible
    // bug (the key does not exist in the translations catalogue).
    'text': t('labels', 'delete'),
    'class': 'cd-btn cd-btn-danger',
    'click': function() {
      var fake_form = {
        url: CaldaverConf.base_app_url + 'calendars/delete',
        data: $('#calendar_delete_form').serializeObject()
      };

      destroy_dialog('#calendar_delete_dialog');

      send_form({
        form_object: fake_form,
        success: function(removed_calendar) {
          // Just remove deleted calendar
          $('.calendar_list li.available_calendar').each(function(index) {
            var thiscal = $(this).data();
            if (thiscal.calendar == removed_calendar) {
              $('#calendar_view').fullCalendar('removeEventSource', thiscal.eventsource);
              $(this).remove();
              return false; // stop looking for calendar
            }
          });
        },
        exception: function(data) {
          show_error(t('messages', 'error_caldelete'), data);
        }
      });
    }
  },
  {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary cd-enter-target',
    'click': function() { destroy_dialog('#calendar_delete_dialog'); }
  }
  ];

  show_dialog({
    template: 'calendar_delete_dialog',
    data: data,
    title: title,
    buttons: buttons,
    divname: 'calendar_delete_dialog',
    width: 440
  });

};


/**
 * Shows the 'Remove shared calendar' dialog
 */
var shared_calendar_remove_dialog = function shared_calendar_remove_dialog(calendar_obj) {
  destroy_dialog('#calendar_modify_dialog');
  destroy_dialog('#calendar_delete_dialog');

  var calendar_url = calendar_obj.calendar || calendar_obj.url;
  var title = t('labels', 'delete_shared_calendar_title');

  var data = $.extend({}, calendar_obj, {
    calendar: calendar_url,
    csrf: csrf_value,
    csrf_token_name: csrf_id,
    csrf_token_value: csrf_value,
    applyid: 'shared_calendar_remove_form',
    frm: {
      action: CaldaverConf.base_app_url + 'calendars/shared/remove',
      method: 'post'
    }
  });

  var buttons = [
  {
    'text': t('labels', 'delete'),
    'class': 'cd-btn cd-btn-danger-ghost',
    'click': function() {
      var fake_form = {
        url: CaldaverConf.base_app_url + 'calendars/shared/remove',
        data: {
          calendar: calendar_url,
          csrf: csrf_value
        }
      };

      destroy_dialog('#shared_calendar_remove_dialog');

      send_form({
        form_object: fake_form,
        success: function() {
          var $row = $('#shared_calendar_list li.available_calendar').filter(function() {
            var thiscal = $(this).data();
            return thiscal && (thiscal.calendar === calendar_url || thiscal.url === calendar_url);
          }).first();

          if ($row.length) {
            var evsrc = $row.data().eventsource;
            if (evsrc && $('#calendar_view').data('fullCalendar')) {
              $('#calendar_view').fullCalendar('removeEventSource', evsrc);
            }
            $row.remove();
          }

          if ($('#shared_calendar_list li.available_calendar').length === 0) {
            $('#shared_calendar_list').hide();
          }
        },
        exception: function(err) {
          show_error(t('messages', 'error_caldelete'), err);
        }
      });
    }
  },
  {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary cd-enter-target',
    'click': function() { destroy_dialog('#shared_calendar_remove_dialog'); }
  }
  ];

  show_dialog({
    template: 'shared_calendar_remove_dialog',
    data: data,
    title: title,
    buttons: buttons,
    divname: 'shared_calendar_remove_dialog',
    width: 440
  });

};

/*
 * Updates the calendar list and generates eventSources for fullcalendar
 */

var update_calendar_list = function update_calendar_list(maskbody) {
  if (maskbody) {
    loading(true);
  }

  var updcalendar_ajax_req = $.ajax({
    url: CaldaverConf.base_app_url + 'calendars',
    cache: false,
    dataType: 'json'
  });

  updcalendar_ajax_req.then(function() {
    if (maskbody) {
      loading(false);
    }
  });

  updcalendar_ajax_req.fail(function(jqXHR, textStatus, errorThrown) {
    var message = errorThrown;
    $('.calendar-list-loading').text('Unable to load calendars');
    set_mobile_calendar_menu_status('Unable to load calendars');

    // Avoid double warning if the session expired
    if (jqXHR.status === undefined || jqXHR.status != 401) {
      message = jqXHR.responseJSON.message;
      show_error(t('messages', 'error_loading_calendar_list'), message);
    }
  });

  updcalendar_ajax_req.done(function(data, textStatus, jqXHR) {
    var was_hidden = {};

    // Remove old eventSources and remove every list item
    $('.calendar_list li.available_calendar').each(function(index) {
      var data = $(this).data();
      $('#calendar_view').fullCalendar('removeEventSource',
        data.eventsource);

      if ($(this).hasClass('hidden_calendar')) {
        was_hidden[data.calendar] = true;
      }

      $(this).remove();
    });

    var count = 0,
      count_shared = 0,
      own_calendars = document.createDocumentFragment(),
      shared_calendars = document.createDocumentFragment(),
      collected_event_sources = [];

    var calendars = data.data;

    $.each(calendars, function(key, calendar) {
      // This is a hidden calendar
      if (CaldaverUserPrefs.hidden_calendars[calendar.calendar] !== undefined) {
        return true; // Equivalent to 'continue' inside a $.each
      }
      count++;

      // Some values need to be generated
      if (calendar.color === undefined || calendar.color === null) {
        calendar.color = CaldaverConf.default_calendar_color;
      } else {
        calendar.color = calendar.color.substr(0,7);
      }
      calendar.fg = fg_for_bg(calendar.color);

      var li = generate_calendar_entry(calendar);

      if (calendar.calendar === CaldaverUserPrefs.default_calendar) {
        li.addClass('default_calendar');
      }

      if (was_hidden[calendar.calendar]) {
        li.addClass('hidden_calendar');
      } else {
        collected_event_sources.push($(li).data().eventsource);
      }

      if (calendar.is_shared === true) {
        count_shared++;
        shared_calendars.appendChild(li[0]);
      } else {
        own_calendars.appendChild(li[0]);
      }

    });

    // No calendars?
    if (count === 0) {
      // Some CalDAV servers (e.g. DAViCal) create first calendar on first
      // login. Let's reload calendar list again
      var last_calendar_count = $('#calendar_view').data('calendar-count');

      if (last_calendar_count === undefined) {
        $('#calendar_view').data('calendar-count', 0);
        setTimeout(function() {
          update_calendar_list(false);
        }, 1);
        return;
      }

      // Calendar list received empty twice
      $('.calendar-list-loading').text('No calendars found');
      set_mobile_calendar_menu_status('No calendars found');
      show_error(t('messages','notice_no_calendars'), '');
      $('#shortcut_add_event').attr('disabled', 'disabled');
      return;
    }

    $('#calendar_view').data('calendar-count', count);
    $('.calendar-list-loading').remove();

    // [B4] #own_calendar_list was removed from the sidebar; only shared
    // calendars are listed now. Guard the append so personal calendars still
    // feed FullCalendar via collected_event_sources without touching a node
    // that no longer exists.
    var $ownUl = $('#own_calendar_list ul');
    if ($ownUl[0]) {
      $ownUl[0].appendChild(own_calendars);
    }

    // Hide unused block
    if (count_shared === 0) {
      $('#shared_calendar_list').hide();
    } else {
      $('#shared_calendar_list ul')[0]
        .appendChild(shared_calendars);
      $('#shared_calendar_list').show();
    }

    // Add event sources
    while (count--) {
      $('#calendar_view').fullCalendar('addEventSource',
        collected_event_sources[count]);
    }

    $('#shortcut_add_event').removeAttr('disabled');
    sync_mobile_calendar_menu();

  });
};

var sync_mobile_calendar_menu = function sync_mobile_calendar_menu() {
  var $menu = $('.mobile-calendar-menu-calendars');

  if ($menu.length === 0) {
    return;
  }

  $menu.empty();

  var $calendars = $('#own_calendar_list li.available_calendar, #shared_calendar_list li.available_calendar');

  if ($calendars.length === 0) {
    set_mobile_calendar_menu_status('Loading calendars...');
    return;
  }

  $calendars.each(function() {
    var $calendar = $(this);
    var data = $calendar.data();
    var pressed = !$calendar.hasClass('hidden_calendar');
    var $button = $('<button/>', {
      type: 'button',
      'class': 'mobile-calendar-account',
      'data-calendar-url': data.calendar,
      'aria-pressed': String(pressed)
    });

    $('<span/>', {
      'class': 'mobile-calendar-account-color'
    })
      .css('background-color', data.color || CaldaverConf.default_calendar_color)
      .appendTo($button);

    $('<span/>', {
      'class': 'mobile-calendar-account-name',
      text: data.displayname || data.calendar
    }).appendTo($button);

    if (data.is_shared === true) {
      $('<i/>', {
        'class': 'fa fa-share mobile-calendar-account-shared',
        'aria-hidden': 'true'
      }).appendTo($button);
    }

    $menu.append($button);
  });
};

var set_mobile_calendar_menu_status = function set_mobile_calendar_menu_status(message) {
  var $menu = $('.mobile-calendar-menu-calendars');

  if ($menu.length === 0) {
    return;
  }

  $menu.empty().append($('<span/>', {
    'class': 'mobile-calendar-menu-empty',
    text: message
  }));
};

/**
 * Function used to query the server for events
 */
var generate_event_source = function generate_event_source(calendar) {
  var ajax_options = {
      // If #calendar is not used, Fullcalendar will be confused when
      // calling removeEventSource, and will remove all calendars
      url: CaldaverConf.base_app_url + 'events#' + calendar,
      cache: false,
      data: function() {
        return {
          calendar: calendar,
          timezone: calendar_timezone()
        };
      },
      // Defect 2: the server returns {events: [...], errors: [...]} so that a
      // single malformed calendar does not abort the whole request. FullCalendar
      // expects a plain JSON array, so we unwrap `events` here and surface the
      // per-calendar `errors` list via a non-blocking toast. Plain-array
      // responses (older servers / cached payloads) pass through unchanged.
      dataFilter: function(data) {
        if (!data) {
          return data;
        }
        try {
          var parsed = JSON.parse(data);
        } catch (error) {
          return data;
        }
        if (parsed && Array.isArray(parsed.events)) {
          if (parsed.errors && parsed.errors.length) {
            show_calendar_partial_errors(calendar, parsed.errors);
          }
          return JSON.stringify(parsed.events);
        }
        return data;
      },
      error: function (jqXHR, textStatus, errorThrown) {
        if (should_ignore_event_load_error(jqXHR, textStatus)) {
          return;
        }

        show_error(t('messages', 'error_interfacefailure'),
            t('messages', 'error_loadevents', { '%cal' : calendar }));
      }
  };

  return ajax_options;
};

/**
 * Keeps session alive. Sends a request every 60 seconds
 */
var keep_session_active = function keep_session_active() {
  var sessrefresh_ajax_req = $.ajax({
    url: CaldaverConf.base_app_url + 'keepalive',
    cache: false,
    method: 'GET'
  });

  sessrefresh_ajax_req.done(function(data, textStatus, jqXHR) {
      setTimeout(function() {
        keep_session_active();
      }, 60000);
  });
};

/**
 * Adds button icons
 */
var add_button_icons = function add_button_icons(buttons) {
  buttons.filter('button.addicon')
    .removeClass('addicon')
    .removeClass('ui-button-text-only')
    .addClass('ui-button-text-icon-primary')
    .each(function(k, v) {
      var classes = $(v).attr('class').split(' ');
      $.each(classes, function(i, j) {
        if (j.match(/^btn-icon-/)) {
          // [H-01] The glyph span is decorative; without aria-hidden TalkBack
          // reads the PUA codepoint ("\uf00c Save") instead of the label.
          $(v).prepend('<span class="ui-button-icon-primary ui-icon '+ j +'" aria-hidden="true"></span>');
          $(v).removeClass(j);
          return false;
        }
      });
    });
};

/**
 * Prepends the decorative verb glyph (check for primary, trash for danger)
 * to jQuery-UI dialog buttons.
 *
 * [H-01 r2] The glyphs used to come from CSS ::before content, which
 * Chromium exposes as accessible text — TalkBack read "\uf00c Save" and
 * "\uf014 Delete". The same glyphs now render as real <i> elements hidden
 * from assistive tech, so the button's accessible name is its text.
 * Idempotent per button; no-ops for non-verb buttons (secondary/ghost).
 *
 * @param jQuery $buttons Dialog buttonset children
 */
var add_dialog_button_glyphs = function add_dialog_button_glyphs($buttons) {
  $buttons.each(function(k, v) {
    var $button = $(v);
    if ($button.data('cd-glyph') === true) {
      return;
    }
    var glyph = null;
    if ($button.is('.cd-btn-primary')) {
      glyph = 'fa-check';
    } else if ($button.is('.cd-btn-danger, .cd-btn-danger-ghost')) {
      glyph = 'fa-trash';
    }
    if (glyph === null) {
      return;
    }
    $button.data('cd-glyph', true);
    $button.prepend('<i class="fa ' + glyph + ' cd-btn-glyph" aria-hidden="true"></i>');
  });
};

/*
 * [T-3] Calendar color field: keeps the #rrggbb text input (wire protocol:
 * name="calendar_color", class .pick_color) and syncs it with a native
 * <input type="color"> companion plus a live swatch preview. Replaces the
 * 2013-era jquery.colorPicker popup. No-op when the field isn't present.
 */
var bind_color_field = function bind_color_field(scope) {
  var $scope = $(scope);
  var $text = $scope.find('input.pick_color');
  var $picker = $scope.find('input[type="color"]');
  var $swatch = $scope.find('.color-swatch');
  if ($text.length === 0 || $picker.length === 0) {
    return;
  }
  var sync = function sync(value) {
    $swatch.css('background-color', value);
    $picker.val(value);
  };
  $text.on('input', function() { sync($text.val()); });
  $picker.on('input change', function() { $text.val($picker.val()); sync($picker.val()); });
  sync($text.val());
};

/**
 * Generates a new calendar entry
 */
var generate_calendar_entry = function generate_calendar_entry(data) {
  var eventsource = generate_event_source(data.calendar);
  eventsource.color = data.color;
  eventsource.textColor = data.fg;

  // Shared calendars
  if (data.is_shared === true && data.writable === false) {
    eventsource.editable = false;
  }

  data.eventsource = eventsource;

  var $out;

  render_template('calendar_list_entry', data, function(out) {
    $out = $(out);

    // Associate data + eventsource to new list item
    $out.data(data);
  });

  return $out;
};

/**
 * Gets calendar data from its internal name
 */
var get_calendar_data = function get_calendar_data(calendar_url) {
  var matches = $('.calendar_list').find('[data-calendar-url="'+calendar_url+'"]');

  if (matches.length == 1) {
    return $(matches[0]).data();
  }
};

/**
 * Gets calendar display name from its internal name
 */
var get_calendar_displayname = function get_calendar_displayname(calendar_url) {
  var data = get_calendar_data(calendar_url);

  if (data === undefined || data.displayname === undefined) {
    return '(?)';
  } else {
    return data.displayname;
  }
};


/**
 * Gets an event data from FullCalendar
 *
 * @param string id
 * @return Object|undefined
 */
var get_event_data = function get_event_data(id) {
  var data = $('#calendar_view').fullCalendar('clientEvents', id);

  if (data.length === 0) {
    return undefined;
  }

  return data[0];
};

/**
 * Gets the base event for a given instance. Looks for it on currently
 * loaded events, and queries the server for it in case it is not found. This
 * is frequent on recurrent events, as the first event might have started some
 * days/months/years back
 *
 * @param Object instance Original event instance data
 * @param callback success Function that will be called if the event is found.
 * @param callback fail Function that will be called if the event is not found.
 * @return Object|undefined
 */
var load_base_event_for = function load_base_event_for(instance, success, fail) {
  // Query the server
  var search = $.getJSON(
      CaldaverConf.base_app_url + 'eventbase',
      {
        calendar: instance.calendar,
        timezone: CaldaverUserPrefs.timezone,
        uid: instance.uid
      }
  );

  // Add the base event to the calendar, event if it is not rendered. We need
  // Fullcalendar to apply some transformations to the data provided by
  // the backend
  search.done(function(event_data) {
    success(event_data);
  });

  search.fail(fail);
};

/*
 * Reloads an event source
 */
var reload_event_source = function reload_event_source(cal) {
  var eventsource;

  $('.calendar_list li.available_calendar').each(function(index) {
    var thiscal = $(this).data();
    if (thiscal.calendar == cal) {
      eventsource = thiscal.eventsource;
      return false; // stop looking for calendar
    }
  });

  if (eventsource !== undefined) {
    $('#calendar_view').fullCalendar('removeEventSource', eventsource);
    $('#calendar_view').fullCalendar('addEventSource', eventsource);
  } else {
    show_error(t('messages', 'error_interfacefailure'),
        t('messages', 'error_calendarnotfound', {'%calendar' : cal }));
  }

};

/**
 * Returns a foreground color for a given background
 */
var fg_for_bg = function fg_for_bg(color) {
  var colr = parseInt(color.substr(1), 16);

  var is_dark = (colr >>> 16) + // R
    ((colr >>> 8) & 0x00ff) + // G
    (colr & 0x0000ff) < 500; // B

  return (is_dark) ? '#ffffff' : '#000000';
};


/**
 * This method is called when a session has expired
 */
var session_expired = function session_expired() {
  $('.ui-dialog-content').dialog('close');

  show_error(t('messages', 'error_sessexpired'),
      t('messages', 'error_loginagain'));
  setTimeout(function() {
    window.location = CaldaverConf.base_url;
  }, 2000);
};

/**
 * Handles events on share calendar dialog
 */
var shares_manager = function shares_manager() {

  var shares_list = $('#shares');

  shares_manager_no_entries_placeholder();

  shares_list.on('click', '.remove', function(event) {
    $(this).closest('.share').remove();
    shares_manager_no_entries_placeholder();
  });

  $('#new_share').on('click', function(event) {
    var filter = $('#calendar_share_filter');

    // No 'add share' form is already being shown. Just render it
    if (filter.length === 0) {
      render_template('calendar_share_row', {new: "1"}, function(out) {
        $('#shares').append(out);
        shares_manager_no_entries_placeholder();
        shares_manager_enable_autocomplete();
        $('#calendar_share_filter').focus();
      });
      return;
    }

    // Form already shown. Just give it focus
    filter.focus();


  });

};

/**
 * Shows the placeholder for empty share lists
 */
var shares_manager_no_entries_placeholder = function shares_manager_no_entries_placeholder() {
  var shares = $('#shares');
  if (shares.find('.share').length === 0) {
    $('#no_shares').show();
  } else {
    $('#no_shares').hide();
  }
};

/**
 * Enables autocompletion on the 'username' field when adding a new share
 */
var shares_manager_enable_autocomplete = function shares_manager_enable_autocomplete() {
  // Autocomplete caching
  var user_autocomplete_cache = {}, lastXhr;

  $('#calendar_share_filter').autocomplete({
    minLength: 3,
    source: function(request, response) {
      var term = request.term;

      if (term in user_autocomplete_cache) {
        response(user_autocomplete_cache[term]);
        return;
      }

      lastXhr = $.getJSON(CaldaverConf.base_app_url + 'principals',
        request, function(data, status, xhr) {
          user_autocomplete_cache[term] = data;
          if (xhr === lastXhr) {
            response(data);
          }
        }
      );
    },
    select: function( event, ui ) {
              // Turn user input into a new share row
              var permissions = $('#calendar_share_add_rw').val();
              render_template('calendar_share_row', {
                  with: ui.item.url,
                  displayname: ui.item.url, // TODO pass displayname and email
                  rw: permissions
                },
                function(out) {
                  $('#calendar_share_add_row').before(out);
                  $('#calendar_share_filter').val('').focus();
                });
              return false;
            }
  });

  $('#calendar_share_filter').data('ui-autocomplete')._renderItem = function(ul, item) {
    var text = '<a><i class="fa fa-user"></i> ' + item.displayname;

    if (item.email !== null) {
      text += ' <span style="font-style: italic">&lt;' + item.email + '&gt;</span>';
    }

    text += '</a>';

    return $('<li></li>')
      .data('item.autocomplete', item)
      .append(text)
      .appendTo(ul);
  };
};


/*
 * Reminders manager
 */

var reminders_manager = function reminders_manager() {

  var manager = $('#reminders');

  reminders_manager_no_entries_placeholder();

  manager.on('click', '.remove', function(event) {
      var $row = $(this).closest('.reminder');
      // [E29] If this reminder has a non-zero count, confirm before
      // discarding it so the user doesn't lose a configured alert with a
      // stray tap.
      var countVal = 0;
      var $count = $row.find('input[name="reminders[count][]"]');
      if ($count.length) {
        countVal = parseInt(($count.val() || '0').toString(), 10) || 0;
      }
      if (countVal > 0) {
        var msg = t('messages', 'confirm_remove_reminder');
        if (msg === 'messages.confirm_remove_reminder') {
          msg = 'Remove this reminder?';
        }
        var ok = window.confirm(msg);
        if (!ok) {
          return;
        }
      }
      $row.remove();
      reminders_manager_no_entries_placeholder();
  });

  manager.parent().on('click', '#new_reminder', function(event) {
    render_template('reminder_row', {}, function(out) {
      $('#reminders').append(out);
      reminders_manager_no_entries_placeholder();
    });
  });
};

/*
 * Shows/hides reminders placeholder when no reminders are set up
 */

var reminders_manager_no_entries_placeholder = function reminders_manager_no_entries_placeholder() {
  var manager = $('#reminders');
  if (manager.find('.reminder').length === 0) {
    $('#no_reminders').show();
  } else {
    $('#no_reminders').hide();
  }
};



/**
 * Event render
 */
var event_render_callback = function event_render_callback(event, element) {
  // Icons
  var icons = [];

  if (event.rrule !== undefined) {
    icons.push('fa-repeat');
  }
  if (event.reminders !== undefined && event.reminders.length > 0) {
    icons.push('fa-bell-o');
  }

  // Prepend icons
  if (icons.length !== 0) {
    var icon_html = $('<span class="fc-event-icons"></span>');
    $.each(icons, function(n, i) {
      icon_html.append('<i class="fa ' + i + '"></i>');
    });

    element.find('.fc-title').after(icon_html);
  }

};

/**
 * Event click
 */
var event_click_callback = function event_click_callback(event,
    jsEvent, view) {

  var caldata = get_calendar_data(event.calendar);

  if (caldata === undefined) {
    show_error(t('messages', 'error_interfacefailure'),
        t('messages', 'error_calendarnotfound', {'%calendar' : event.calendar }));
    return;
  }

  var event_data = $.extend({},
    event,
    { caldata: caldata }
  );

  if (caldata.is_shared === true && caldata.writable === false) {
    event_data.disable_actions = true;
  }

  if (event_data.rrule !== undefined) {
    var rrule = RRule.fromString(event_data.rrule);
    event_data.rrule_explained = CaldaverRepeat.explainRRule(rrule);
  }

  event_data.readable_dates = CaldaverDateAndTime.formatEventDates(event_data);

  if (is_mobile_viewport()) {
    show_mobile_event_details(event_data);
    return;
  }

  // Event details popup
  render_template('event_details_popup', event_data, function(out) {
    event_details_popup.set({
      'content.text': out,
      'content.title': event_data.title,
    })
    .reposition(jsEvent)
    .show(jsEvent);
  });


};

var show_mobile_event_details = function show_mobile_event_details(event_data) {
  var color = event_data.caldata.color || CaldaverConf.default_calendar_color;
  var $view = $('<section/>', {
    id: 'mobile_event_details_view',
    'class': 'mobile-event-details-view',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-labelledby': 'mobile_event_details_title'
  });
  var $toolbar = $('<div/>', {
    'class': 'mobile-event-details-toolbar'
  }).appendTo($view);

  $('<button/>', {
    type: 'button',
    'class': 'mobile-event-detail-back',
    'aria-label': 'Back'
  })
    .append('<i class="fa fa-arrow-left" aria-hidden="true"></i>')
    .appendTo($toolbar)
    .on('click', close_mobile_event_details);

  var $actions = $('<div/>', {
    'class': 'mobile-event-detail-actions'
  }).appendTo($toolbar);

  if (event_data.disable_actions !== true) {
    $('<button/>', {
      type: 'button',
      'aria-label': t('labels', 'modify')
    })
      .append('<i class="fa fa-pencil" aria-hidden="true"></i>')
      .appendTo($actions)
      .on('click', function() {
        close_mobile_event_details();
        modify_event_handler(event_data.id);
      });

    $('<button/>', {
      type: 'button',
      'aria-label': t('labels', 'delete')
    })
      .append('<i class="fa fa-trash" aria-hidden="true"></i>')
      .appendTo($actions)
      .on('click', function() {
        close_mobile_event_details();
        event_delete(event_data.id);
      });
  }

  $('<button/>', {
    type: 'button',
    'aria-label': 'More'
  })
    .append('<i class="fa fa-ellipsis-v" aria-hidden="true"></i>')
    .appendTo($actions);

  var $hero = $('<header/>', {
    'class': 'mobile-event-details-hero'
  })
    .css('background-color', color)
    .appendTo($view);

  $('<h1/>', {
    id: 'mobile_event_details_title',
    text: event_data.title || ''
  }).appendTo($hero);

  $('<p/>', {
    text: event_data.readable_dates || ''
  }).appendTo($hero);

  var $body = $('<div/>', {
    'class': 'mobile-event-details-body'
  }).appendTo($view);

  $('<p/>', {
    'class': 'mobile-event-calendar-line',
    text: t('labels', 'calendar') + ': ' + (event_data.caldata.displayname || '')
  }).appendTo($body);

  if (event_data.location) {
    $('<p/>', {
      'class': 'mobile-event-muted-line',
      text: event_data.location
    }).appendTo($body);
  }

  if (event_data.description) {
    $('<p/>', {
      'class': 'mobile-event-muted-line',
      text: event_data.description
    }).appendTo($body);
  }

  $('<h2/>', {
    text: 'REMINDERS'
  }).appendTo($body);

  var reminders = event_data.reminders || [];
  if (reminders.length === 0) {
    $('<p/>', {
      'class': 'mobile-event-muted-line',
      text: 'No reminders'
    }).appendTo($body);
  } else {
    $.each(reminders, function(index, reminder) {
      $('<p/>', {
        'class': 'mobile-event-reminder-line',
        text: reminder.related === 'END' ? 'After end of event' : 'Before start of event'
      }).appendTo($body);
    });
  }

  $('#mobile_event_details_view').remove();
  $('body').addClass('mobile-event-details-open').append($view);
};

var close_mobile_event_details = function close_mobile_event_details() {
  $('#mobile_event_details_view').remove();
  $('body').removeClass('mobile-event-details-open');
};

/**
 * Calendar slots dragging
 */
var slots_drag_callback = function slots_drag_callback(start, end, jsEvent, view) {
  var pass_allday = false;

  // In month view, start and end are passed as date-only moment objects
  if (view.name != 'month' && !start.hasTime()) {
    pass_allday = true;
  }

  if (view.name == 'month' || pass_allday === true) {
    end.subtract(1, 'day');
  }

  var data = {
    start: start,
    end: end,
    allDay: pass_allday,
    view: view.name
  };

  // Unselect every single day/slot
  $('#calendar_view').fullCalendar('unselect');
  open_event_edit_dialog(data);
};

/**
 * Event resizing
 */

var event_resize_callback = function event_resize_callback(event, delta, revertFunc, jsEvent, ui, view ) {
  var allDay = !event.start.hasTime();

  event_alter('resize', event, delta, allDay, revertFunc, jsEvent, ui, view);
};

/**
 * Event drag and drop
 */

var event_drop_callback = function event_drop_callback(event, delta, revertFunc, jsEvent, ui, view) {
  var allDay = !event.start.hasTime();

  event_alter('drop', event, delta, allDay, revertFunc, jsEvent, ui, view);
};


/**
 * Event alter via drag&drop or resizing it
 */
var event_alter = function event_alter(alterType, event, delta, allDay, revertFunc, jsEvent, ui, view) {
  var fake_form = {
    url: CaldaverConf.base_app_url + 'events/' + alterType,
    data: {
      uid: event.uid,
      calendar: event.calendar,
      etag: event.etag,
      delta: delta.asMinutes(),
      allday: allDay,
      was_allday: event.orig_allday,
      timezone: CaldaverUserPrefs.timezone,
    }
  };

  // Pass RECURRENCE-ID if event is recurrent
  if (event.rrule !== undefined) {
      fake_form.data.recurrence_id = event.recurrence_id;
  }

  fake_form.data[csrf_id] = get_csrf_token();

  send_form({
    form_object: fake_form,
    success: function(data) {
      var is_recurrent = (event.rrule !== undefined);

      // Update ETag for all instances
      updateEvents(event.id, is_recurrent, { etag: data.etag });

      // Set orig_allday just for this instance
      updateEvents(event.id, false, { orig_allday: event.allDay });

      // Update is_exception and has_exceptions for recurrent events
      if (is_recurrent) {
        updateEvents(event.id, true, { has_exceptions: true });
        updateEvents(event.id, false, { is_exception: true });
      }
    },
    exception: function(data) {
      show_error(t('messages', 'error_modfailed'), data);
      revertFunc();
    },
    error: function() {
      revertFunc();
    }
  });
};

/**
 * Deletes an event
 * Called when user clicks on 'Delete' from the event details popup
 *
 * @param string event_id Event internal id
 */
var event_delete = function event_delete(event_id) {
  var data = get_event_data(event_id);

  if (data === undefined) {
    show_error(t('messages', 'error_interfacefailure'),
      t('messages', 'error_current_event_not_loaded'));
    return;
  }

  // Non recurrent event. Confirm before removing it.
  if (data.rrule === undefined) {
    event_delete_confirm(data);
    return;
  }

  // This is a recurrent event. Ask user if he/she wants to remove
  // all instances or just this one
  event_delete_recurrent_dialog(data);
};

/**
 * Resolves the human-readable name of an event for delete-confirm copy.
 *
 * [F-02 r2] Event objects carry the name in `title` (the details view reads
 * event_data.title); round 1 read `data.summary`, which is only present on
 * summary-only payloads, so the device confirm never showed the event name.
 * Chain: title, then summary, then empty — callers substitute their generic
 * copy for an empty result.
 *
 * @param Object data Event data
 * @return string Event name ('' when the object carries none)
 */
var event_delete_name = function event_delete_name(data) {
  if (data.title) {
    return data.title;
  }
  if (data.summary) {
    return data.summary;
  }
  return '';
};

var event_delete_confirm = function event_delete_confirm(data) {
  // [T-7] Styled confirm dialog replaces the native window.confirm().
  // [F-02] Title and message come from the dictionary (labels.deleteevent,
  // messages.deleteevent_confirm with the %title% token), guarded by t_safe
  // so a dict miss can never render raw keys again.
  show_confirm({
    title: t_safe('labels', 'deleteevent', {}, 'Delete event'),
    message: t_safe('messages', 'deleteevent_confirm',
      { '%title%': event_delete_name(data) || 'this event' },
      'Delete this event? This cannot be undone.'),
    confirm_text: t('labels', 'delete'),
    danger: true,
    on_confirm: function() { event_delete_proceed(data); }
  });
};


/**
 * Proceed to delete an event/event instance
 *
 * @param Object data Event data
 * @param string recurrence_id Optional RECURRENCE-ID
 */
var event_delete_proceed = function event_delete_proceed(data, recurrence_id) {
  var remove_all_instances = false;
  if (typeof recurrence_id === "undefined") {
    recurrence_id = null;
    remove_all_instances = true;
  }

  var remove_params = {
    calendar: data.calendar,
    uid: data.uid,
    href: data.href,
    etag: data.etag,
    recurrence_id: recurrence_id
  };
  remove_params[csrf_id] = get_csrf_token();

  send_form({
    form_object: {
      url: CaldaverConf.base_app_url + 'events/delete',
      data: remove_params
    },
    success: function(rdata) {
      // ETag is returned by the backend when removing a single instance of a recurring
      // event
      var etag = rdata.etag;

      removeEvents(data.id, remove_all_instances, etag);
    },
    exception: function(rdata) {
      show_error(t('messages', 'error_event_not_deleted'), rdata);
    }
  });
};

/**
 * Shows a dialog to let the user choose between removing all instances of a
 * recurrent event or just the current instance
 *
 * @param Object data Event data
 */
var event_delete_recurrent_dialog = function event_delete_recurrent_dialog(data) {
  var button_only_this_repetition = {
    'text': t('labels', 'delete_only_this_repetition'),
    'class': 'cd-btn cd-btn-secondary',
    'click': function() {
      event_delete_proceed(data, data.recurrence_id);
      destroy_dialog('#event_delete_dialog');
    }
  };

  var button_all_repetitions = {
    'text': t('labels', 'delete_all_repetitions'),
    'class': 'cd-btn cd-btn-danger',
    'click': function() {
      event_delete_proceed(data);
      destroy_dialog('#event_delete_dialog');
    }
  };

  // [T-5] Explicit Cancel: the chooser previously had no cancel path at
  // all (dismissal only via Esc/X). Destructive-first order with the safe
  // default (Cancel) as the Enter target.
  var button_cancel = {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary cd-enter-target',
    'click': function() { destroy_dialog('#event_delete_dialog'); }
  };

  var buttons = [ button_all_repetitions, button_only_this_repetition, button_cancel ];

  data.applyid = 'event_delete_form';

  show_dialog({
    template: 'event_delete_recurrent_dialog',
    data: data,
    title: t_safe('labels', 'deleteevent', {}, 'Delete event'),
    buttons: buttons,
    divname: 'event_delete_dialog',
    width: 400
  });

};

// Edit/Modify link
var modify_event_handler = function modify_event_handler(event_id) {
  var current_event = get_event_data(event_id);
  if (current_event === undefined) {
    show_error(t('messages', 'error_interfacefailure'),
      t('messages', 'error_current_event_not_loaded'));
    return;
  }

  // Is this a recurrent event?
  if (current_event.rrule === undefined) {
    open_event_edit_dialog(current_event);
    return;
  }

  // Ask user if he wants to edit base instance or just this instance
  open_event_modify_recurrent_dialog(current_event);
};


/**
 * Opens a dialog asking the user what he/she wants to do: edit the
 * base event for a recurrent event, or just this instance
 *
 * @param Object event
 */
var open_event_modify_recurrent_dialog = function open_event_modify_recurrent_dialog(event) {
  var button_only_this_repetition = {
    'text': t('labels', 'edit_only_this_repetition'),
    'class': 'cd-btn cd-btn-primary cd-enter-target',
    'click': function() {
      destroy_dialog('#event_edit_recurrent_dialog');
      open_event_edit_dialog(event);
    }
  };

  var button_all_repetitions = {
    'text': t('labels', 'edit_all_repetitions'),
    'class': 'cd-btn cd-btn-secondary',
    'click': function() {
      destroy_dialog('#event_edit_recurrent_dialog');

      load_base_event_for(
          event,
          function(base) {
            open_event_edit_dialog(base);
          },
          function(jqXHR, textStatus) {
            show_error(t('messages', 'error_interfacefailure'), textStatus);
          }
      );
    }
  };

  // [T-5] Non-destructive chooser: the affirmative action (edit this
  // occurrence) is the safe Enter target; Cancel trails.
  var button_cancel = {
    'text': t('labels', 'cancel'),
    'class': 'cd-btn cd-btn-secondary',
    'click': function() { destroy_dialog('#event_edit_recurrent_dialog'); }
  };

  var buttons = [ button_only_this_repetition, button_all_repetitions, button_cancel ];

  show_dialog({
    template: 'event_edit_recurrent_dialog',
    data: event,
    title: t('labels', 'editevent'),
    buttons: buttons,
    divname: 'event_edit_recurrent_dialog',
    width: 400
  });

};

// Shows a calendar
var show_calendar = function show_calendar(calendar_obj) {
  $('#calendar_view').fullCalendar('addEventSource', calendar_obj.data().eventsource);
  calendar_obj.removeClass('hidden_calendar');
  calendar_obj.find('.calendar-toggle').attr('aria-pressed', 'true');
  sync_mobile_calendar_menu();
};

// Hides a calendar
var hide_calendar = function hide_calendar(calendar_obj) {
  $('#calendar_view').fullCalendar('removeEventSource', calendar_obj.data().eventsource);
  calendar_obj.addClass('hidden_calendar');
  calendar_obj.find('.calendar-toggle').attr('aria-pressed', 'false');
  sync_mobile_calendar_menu();
};

// Toggles calendar visibility
var toggle_calendar = function toggle_calendar(calendar_obj) {
  if (calendar_obj.hasClass('hidden_calendar')) {
    show_calendar(calendar_obj);
  } else {
    hide_calendar(calendar_obj);
  }
};

// Gets csrf token value
var get_csrf_token = function get_csrf_token() {
  return csrf_value;
};

// Loading indicator
var loading = function loading(status) {
  var $loading = $('#loading');
  var $refresh = $('#button-refresh');
  if (status === false) {
    $refresh.removeAttr('disabled');
    $loading.hide();
  } else {
    $refresh.attr('disabled', 'disabled');
    $loading.show();
  }
};

// Printing helpers

var beforePrint = function beforePrint() {
  // Prepare calendar for printing
  $('#calendar_view').addClass('printing');
  $('#calendar_view').fullCalendar('render');
};

var afterPrint = function afterPrint() {
  $('#calendar_view').removeClass('printing');
  $('#calendar_view').fullCalendar('render');
};


// Apply printing helpers to document
var setup_print_tweaks = function setup_print_tweaks() {
  if (window.matchMedia) {
    var mediaQueryList = window.matchMedia('print');
    mediaQueryList.addListener(function(mql) {
        if (mql.matches) {
          beforePrint();
        } else {
          afterPrint();
        }
    });
  }

  window.onbeforeprint = beforePrint;
  window.onafterprint = afterPrint;
};

var setup_topbar_menu = function setup_topbar_menu() {
  var $button = $('.topbar-menu');
  var $sidebar = $('#sidebar');
  var $mobile_section_menu = $('.mobile-section-menu');

  if ($button.length === 0 || $sidebar.length === 0) {
    return;
  }

  $button
    .attr('aria-controls', 'sidebar')
    .attr('aria-expanded', 'true')
    .on('click', function(e) {
      e.preventDefault();

      if ($mobile_section_menu.is(':visible')) {
        var mobile_menu_open = $mobile_section_menu.attr('open') !== undefined;
        $mobile_section_menu.prop('open', !mobile_menu_open);
        $button.attr('aria-expanded', String(!mobile_menu_open));
        return;
      }

      set_sidebar_collapsed(!$('body').hasClass('caldaver-sidebar-collapsed'));
    });

  $mobile_section_menu.on('click', '.mobile-calendar-account', function(e) {
    e.preventDefault();

    var calendar_url = $(this).attr('data-calendar-url');
    var $calendar = $('#own_calendar_list li.available_calendar, #shared_calendar_list li.available_calendar')
      .filter(function() {
        return $(this).data('calendar') === calendar_url;
      })
      .first();

    if ($calendar.length === 0) {
      return;
    }

    toggle_calendar($calendar);
    sync_mobile_calendar_menu();
  });

  $(window).on('resize.topbarmenu', function() {
    if (is_mobile_viewport()) {
      set_sidebar_collapsed(false);
    }
  });
};

var set_sidebar_collapsed = function set_sidebar_collapsed(collapsed) {
  $('#sidebar')
    .toggle(!collapsed)
    .attr('aria-hidden', String(collapsed));

  $('body').toggleClass('caldaver-sidebar-collapsed', collapsed);
  $('.topbar-menu').attr('aria-expanded', String(!collapsed));

  if ($('#calendar_view').data('fullCalendar') !== undefined) {
    $('#calendar_view').fullCalendar('render');
  }
};

var close_open_overlay_or_menu = function close_open_overlay_or_menu() {
  var $open_dialog = $('.ui-dialog-content:visible').last();

  if ($open_dialog.length > 0) {
    $open_dialog.dialog('close');
    return true;
  }

  if ($('#ui-datepicker-div:visible').length > 0) {
    $('#ui-datepicker-div').hide();
    return true;
  }

  if (event_details_popup !== undefined &&
      event_details_popup.rendered === true &&
      event_details_popup.elements !== undefined &&
      event_details_popup.elements.tooltip !== undefined &&
      event_details_popup.elements.tooltip.is(':visible')) {
    event_details_popup.hide();
    return true;
  }

  if ($('.mobile-section-menu[open]').length > 0) {
    $('.mobile-section-menu[open]').prop('open', false);
    $('.topbar-menu').attr('aria-expanded', 'false');
    return true;
  }

  return false;
};

var handle_android_back_button = function handle_android_back_button() {
  if (close_open_overlay_or_menu()) {
    return false;
  }

  if (window.history.length > 1) {
    window.history.back();
    return false;
  }

  if (window.Capacitor !== undefined &&
      window.Capacitor.Plugins !== undefined &&
      window.Capacitor.Plugins.App !== undefined &&
      window.Capacitor.Plugins.App.exitApp !== undefined) {
    window.Capacitor.Plugins.App.exitApp();
  }

  return false;
};

var setup_android_back_behavior = function setup_android_back_behavior() {
  var app_plugin = window.Capacitor &&
    window.Capacitor.Plugins &&
    window.Capacitor.Plugins.App;

  document.addEventListener('backbutton', handle_android_back_button, false);

  if (app_plugin !== undefined && app_plugin.addListener !== undefined) {
    app_plugin.addListener('backButton', handle_android_back_button);
  }
};

// [F-09] Native Android back gate: MainActivity evaluates this before it
// steps web history, so BACK closes open dialogs/popups instead of
// navigating under them. Returns true only when an overlay consumed the press.
window.CaldaverAndroidBack = {
  consumeBack: function() {
    return close_open_overlay_or_menu() === true;
  }
};

// Get calendar list
var calendar_list = function calendar_list() {
  var calendars = $('div.calendar_list li.available_calendar');
  var total = calendars.length;
  var result = [];

  for (var i=0;i<total;i++) {
    result.push($(calendars[i]).data());
  }

  return result;
};


// Renders a template
//
var render_template = function render(template_name, template_data, callback) {
  dust.render(template_name, dustbase.push(template_data), function(err, out) {
    if (err !== null) {
      show_error(t('messages', 'error_interfacefailure'), err.message);
      return;
    }

    callback(out);
  });
};

// Check required fields
// Returns false if any of the required fields has no value
var check_required_fields = function check_required_fields(form) {
  var result = true;
  form.find('input:required').each(function() {
    if ($(this).val() === '') {
      $(this).parent().addClass('has-error');
      $(this).focus();
      result = false;
      return true; // Skip to next iteration
    }

    $(this).parent().removeClass('has-error');
  });

  return result;
};

/*
 * Automatically converts all datepickers + timepickers into
 * ISO8601 strings.
 *
 * Looks for .generate-iso8601 wrapping divs, which will have:
 *
 * - An input.date
 * - An input.time
 * - An input.generated, which will get the ISO8601 string value
 *
 * The wrapping div can also have a data-only-date-if-checked attribute,
 * which will contain a selector pointing to a checkbox. If it is checked,
 * then the time part will be ignored and the generated Date will be
 * specified using UTC
 */
var generate_iso8601_values = function generate_iso8601_values(element) {
  var matches = $(element).find('div.generate-iso8601');

  $.each(matches, function(index, div) {
    var datepicker = $(div).find('input.date');
    var timepicker = $(div).find('input.time');

    // Skip this match if the date field is not filled
    if (datepicker.val() === '') {
      $(div).find('input.generated').val('');
      return true;
    }

    var ignore_time = false;
    var ignore_time_data = $(div).data('only-date-if-checked');

    if (ignore_time_data !== undefined) {
      ignore_time = $(ignore_time_data + ":checked").length === 1;
    }


    $(div).find('input.generated').val(
        CaldaverDateAndTime.convertISO8601(
          datepicker,
          timepicker,
          ignore_time,
          form_timezone(element)
        )
    );

  });

};

/**
 * Loads localized strings
 *
 * @param data Array of translations
 */
var setTranslations = function setTranslations(data) {
  CaldaverConf.i18n = data;

  // Localized names
  set_default_datepicker_options();

  // Set RRule language options
  CaldaverRepeat.language = CaldaverRepeat.generateLanguage();
};

/**
 * Function that translates a given label/message
 *
 * @param string domain Message domain (labels, messages, etc)
 * @param string key Message to translate
 * @param Object params Optional parameters
 * @return string
 */
var t = function t(domain, key, params) {
  var full_key = domain + '.' + key;
  var result = CaldaverConf.i18n[full_key];

  if (result === undefined) {
    return full_key;
  }

  for (var i in params) {
    result = result.replace(i, params[i]);
  }

  return result;
};

/**
 * Translation with an English fallback: t() returns the raw "domain.key"
 * when the dictionary misses, which leaks gibberish into the UI (audit F-02).
 * This guard yields the provided fallback instead, for any future dict miss.
 *
 * @param string domain Message domain (labels, messages, etc)
 * @param string key Message to translate
 * @param Object params Optional parameters
 * @param string fallback English text used when the key is missing
 * @return string
 */
var t_safe = function t_safe(domain, key, params, fallback) {
  var full_key = domain + '.' + key;
  var result = t(domain, key, params);

  if (result === full_key) {
    return fallback;
  }

  return result;
};

/**
 * Callback used to translate RRULE explanations
 * t() is not used because rrule.js expects a 'gettext' type
 * callback to be received
 *
 * @param string key Message identifier
 * @return string
 */
var rrule_gettext = function rrule_gettext(key) {
  return t('rrule', key);
};


/**
 * Updates Fullcalendar events several attributes (ETag, etc) that match the
 * passed id
 *
 * @param string id Event id
 * @param bool is_recurrent true if this event repeats
 * @param Object new_properties List of properties to be updated
 */
var updateEvents = function updateEvents(id, is_recurrent, new_properties) {
  var filter = generateIdFilter(id, is_recurrent);

  var events = $('#calendar_view').fullCalendar('clientEvents', filter);

  for (var i=0;i<events.length;i++) {
    for (var property in new_properties) {
      events[i][property] = new_properties[property];
    }
  }
  $('#calendar_view').fullCalendar('updateEvents', events);

  return events.length;
};

/**
 * Removes Fullcalendar events that match the passed id. Useful for
 * recurrent events
 *
 * @param string id Event id
 * @param bool wildcard true to remove all instances of a recurrent event
 * @param string etag ETag of recurrent event, in case this was a single instance removal
 */
var removeEvents = function removeEvents(id, wildcard, etag) {
  // TODO recurrence-ids
  var filter = generateIdFilter(id, wildcard);

  $('#calendar_view').fullCalendar('removeEvents', filter);

  // Update ETag when removing a single instance
  if (wildcard === false && typeof etag !== "undefined") {
      updateEvents(id, true, { etag: etag });
  }
};

/**
 * Generates a filter to search for events, based on a given id
 * and an optional wildcard setting, useful for recurrent events
 *
 * @param string id
 * @param bool wildcard
 */
var generateIdFilter = function generateIdFilter(id, wildcard) {
  var result = id;

  // Look for events with id 'passed_id@*'
  if (wildcard === true) {
    var parts = id.split('@');
    var match_id = parts[0];

    result = function(event) {
      if (event.id === undefined) {
        return false;
      }

      return event.id === id || (event.id.substring(0, match_id.length + 1) == match_id + '@');
    };
  }

  return result;
};

/**
 * Sets a default error handler for AJAX requests, so a 401 will be understood
 * as an expired session
 */
var handle_expired_session = function handle_expired_session() {
  $(document).ajaxError(function(event, jqxhr, settings, thrownError) {
    if (jqxhr.status !== undefined && jqxhr.status == 401) {
      session_expired();
    }
  });
};


/*
 * [E50] Preferences dirty-state guard. Snapshots the prefs form on load and
 * warns the user via a beforeunload prompt if they navigate away with
 * unsaved changes. [T-1] Also drives the sticky savebar: a live "Unsaved
 * changes" indicator and a Discard button that restores the snapshot.
 * Self-contained and no-op when the form isn't on the page
 * (i.e. every page other than /preferences).
 */
(function preferencesDirtyGuard() {
  $(function() {
    var $form = $('#prefs_form');
    if ($form.length === 0) {
      return;
    }

    var snapshot = $form.serialize();
    var $indicator = $('#prefs_unsaved_indicator');
    var $discard = $('#prefs_discard');

    var isDirty = function isDirty() {
      return $form.serialize() !== snapshot;
    };

    // [T-1] Show the indicator and Discard only while the form is dirty.
    var syncIndicator = function syncIndicator() {
      var dirty = isDirty();
      if ($indicator.length) {
        $indicator.prop('hidden', !dirty);
      }
      if ($discard.length) {
        $discard.prop('hidden', !dirty);
      }
    };

    // [T-1] Restore every control from the snapshot string and re-snapshot
    // so the indicator returns to the clean state.
    var restoreSnapshot = function restoreSnapshot() {
      if (typeof URLSearchParams === 'undefined') {
        window.location.reload();
        return;
      }
      var params = new URLSearchParams(snapshot);
      $form.find('input, select, textarea').each(function() {
        var el = this;
        var name = el.name;
        if (!name) {
          return;
        }
        var tag = el.tagName.toLowerCase();
        var type = (el.type || '').toLowerCase();
        if (tag === 'select') {
          el.selectedIndex = -1;
          var options = el.options;
          var wanted = params.get(name);
          for (var i = 0; i < options.length; i++) {
            if (wanted !== null && options[i].value === wanted) {
              el.selectedIndex = i;
              break;
            }
          }
        } else if (type === 'checkbox' || type === 'radio') {
          el.checked = params.get(name) === el.value;
        } else {
          var current = params.get(name);
          el.value = current === null ? '' : current;
        }
      });
      snapshot = $form.serialize();
      syncIndicator();
    };

    $form.on('change input', syncIndicator);
    syncIndicator();

    $discard.on('click', function() {
      restoreSnapshot();
    });

    var submitted = false;
    $form.on('submit', function() {
      submitted = true;
    });

    $(window).on('beforeunload', function(e) {
      if (submitted) {
        return undefined;
      }
      if (isDirty()) {
        e.preventDefault();
        // returnValue must be set for the browser to show the prompt.
        e.originalEvent.returnValue = '';
        return '';
      }
      return undefined;
    });
  });
})();


// vim: sw=2 tabstop=2
